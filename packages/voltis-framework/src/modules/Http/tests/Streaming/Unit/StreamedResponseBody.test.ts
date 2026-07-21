import { describe, expect, test } from "bun:test";

import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { StreamedResponseBody } from "@voltis/modules/Http/Streaming/StreamedResponseBody";
import { StreamClosedError } from "@voltis/modules/Http/Streaming/Errors/StreamClosedError";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

// Engine failure paths log via log().channel("HTTP") — a global logger must
// exist even in tests that do not install the capturing one.
ensureTestLoggerBootstrapped();

const HEARTBEAT_FRAME = ": heartbeat\n\n";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

type Deferred<ValueType = void> = {
    readonly promise: Promise<ValueType>;
    readonly resolve: (value: ValueType) => void;
};

function deferred<ValueType = void>(): Deferred<ValueType>
{
    let capturedResolve!: (value: ValueType) => void;

    const promise = new Promise<ValueType>((resolve) =>
    {
        capturedResolve = resolve;
    });

    return { promise: promise, resolve: capturedResolve };
}

function sleepMs(milliseconds: number): Promise<void>
{
    return new Promise((resolve) =>
    {
        setTimeout(resolve, milliseconds);
    });
}

function decodeChunk(chunk: Uint8Array | undefined): string
{
    if (chunk === undefined)
    {
        throw new Error("Expected a chunk but the read returned no value.");
    }

    return utf8Decoder.decode(chunk);
}

// Structural on purpose: naming a concrete ReadableStreamDefaultReader
// here trips the divergence between Bun's global reader type and the
// node:stream/web one (they disagree on Bun's readMany extension), so the
// drain helper names only the single member it uses.
type BodyChunkReader = {
    read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
};

/**
 * Drain the reader to completion, returning every remaining chunk decoded
 * as UTF-8 text. The cap fails the test loudly if the stream never ends —
 * a hung drain would otherwise stall the runner until the test timeout.
 */
async function drainToCompletion(
    reader: BodyChunkReader,
    maximumReads: number = 64
): Promise<string[]>
{
    const collected: string[] = [];

    for (let readCount = 0; readCount < maximumReads; readCount++)
    {
        const { done, value } = await reader.read();

        if (done === true)
        {
            return collected;
        }

        collected.push(decodeChunk(value));
    }

    throw new Error(`The stream did not complete within ${maximumReads} reads.`);
}

function httpRecordsAtLevel(transport: CapturingTransport, level: LogLevel): readonly LogRecord[]
{
    return transport.records().filter((record) =>
    {
        return record.channel === "HTTP" && record.level === level;
    });
}

/**
 * Observe a signal's abort reason from an "abort" listener rather than a
 * later `signal.reason` read. Two jobs: userland observes disconnect
 * reasons exactly this way (a listener, or a signal passed to `fetch`),
 * and the attached listener pins the reason against a Bun GC fault
 * (observed on Bun 1.3.14) where a reason held only in the signal's
 * native slot — no JS listener attached — can be collected, making a
 * later `signal.reason` read return undefined.
 */
function observeAbortReason(signal: AbortSignal): { reason: () => unknown }
{
    let observedReason: unknown = null;

    signal.addEventListener("abort", () =>
    {
        observedReason = signal.reason;
    }, { once: true });

    return { reason: () => observedReason };
}

type NativeBrokeredRequest = {
    readonly controller: AbortController;
    readonly broker: RequestAbortBroker;
};

/**
 * A broker wired to a native Request whose disconnect the test controls
 * via the returned AbortController — the shape the kernel builds for every
 * real request. Firing the controller AFTER a terminal state and observing
 * a quiet composite signal proves the engine called `release()` there: a
 * still-attached native listener would abort the composite.
 */
function nativeBrokeredRequest(): NativeBrokeredRequest
{
    const controller = new AbortController();
    const request = new Request("https://voltis.test/stream", { signal: controller.signal });

    return { controller: controller, broker: RequestAbortBroker.fromNativeRequest(request) };
}

describe("StreamedResponseBody", () =>
{
    describe("lazy producer start", () =>
    {
        // Regression: with a default queuing strategy (highWaterMark 1)
        // the WHATWG prefill pull() fires one microtask after stream
        // CONSTRUCTION — no reader required — which would start the user
        // producer for every armed stream, including bodies later
        // discarded unread (HEAD, 304, error reset). The engine pins
        // highWaterMark 0 so the first pull only ever comes from genuine
        // consumption; this is the canary for that laziness contract.
        test("the producer callback does not run until the body is first read", async () =>
        {
            let producerInvoked = false;
            const broker = RequestAbortBroker.standalone();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                producerInvoked = true;
                await stream.write("payload");
            }, broker);

            await sleepMs(10);
            expect(producerInvoked).toBe(false);

            const reader = engine.readable.getReader();
            const firstRead = await reader.read();

            expect(producerInvoked).toBe(true);
            expect(firstRead.done).toBe(false);
            expect(decodeChunk(firstRead.value)).toBe("payload");

            const remainder = await drainToCompletion(reader);
            expect(remainder).toEqual([]);
        });

        // Same laziness canary for the event-stream factory. Heartbeats
        // are disabled (interval 0) so an assertion failure here can never
        // leave a scheduled interval behind to outlive the test.
        test("the event-stream producer does not run until the body is first read", async () =>
        {
            let producerInvoked = false;
            const broker = RequestAbortBroker.standalone();

            const engine = StreamedResponseBody.forEventStream(async () =>
            {
                producerInvoked = true;
            }, broker, 0);

            await sleepMs(10);
            expect(producerInvoked).toBe(false);

            const reader = engine.readable.getReader();
            const firstRead = await reader.read();

            expect(producerInvoked).toBe(true);
            expect(firstRead.done).toBe(true);
        });

        test("a body discarded before consumption runs no user code — the HEAD/304/reset flow", async () =>
        {
            let producerInvoked = false;
            const broker = RequestAbortBroker.standalone();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                producerInvoked = true;
                await stream.write("never sent");
            }, broker);

            // The kernel discards ticks after the handler armed the body
            // (HEAD strip, 304 conversion, error reset) — so the stream
            // sits armed but unread across macrotasks first.
            await sleepMs(10);
            await engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
            await sleepMs(10);

            expect(producerInvoked).toBe(false);
            expect(broker.signal.aborted).toBe(false);
        });

        test("discarding an unconsumed event stream schedules no heartbeat timer and leaves the broker untouched", async () =>
        {
            // A 60-second interval would pin the test runner if a timer
            // were scheduled before first read and survived the discard —
            // the leaked-interval hang IS the regression being guarded.
            const broker = RequestAbortBroker.standalone();
            const engine = StreamedResponseBody.forEventStream(async () => {}, broker, 60_000);

            await engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);

            expect(broker.signal.aborted).toBe(false);
        });
    });

    describe("completion", () =>
    {
        test("chunks arrive in write order — strings UTF-8 encoded, Uint8Array passed through byte-for-byte, empty string as a zero-length chunk", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const binaryChunk = new Uint8Array([0x00, 0x01, 0x7f, 0xff]);

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("héllo 🙂");
                await stream.write(binaryChunk);
                await stream.write("");
            }, broker);

            const reader = engine.readable.getReader();

            const firstRead = await reader.read();
            // "🙂" is a surrogate pair (string length 2) that must arrive
            // as its 4-byte UTF-8 encoding, "é" as its 2-byte encoding.
            expect(firstRead.done).toBe(false);
            expect(Array.from(firstRead.value ?? [])).toEqual(Array.from(utf8Encoder.encode("héllo 🙂")));
            expect(decodeChunk(firstRead.value)).toBe("héllo 🙂");

            const secondRead = await reader.read();
            expect(secondRead.done).toBe(false);
            expect(Array.from(secondRead.value ?? [])).toEqual([0x00, 0x01, 0x7f, 0xff]);

            const thirdRead = await reader.read();
            expect(thirdRead.done).toBe(false);
            expect(thirdRead.value?.byteLength).toBe(0);

            const finalRead = await reader.read();
            expect(finalRead.done).toBe(true);
            expect(broker.signal.aborted).toBe(false);
        });

        test("the producer resolving closes the stream cleanly without aborting the request signal", async () =>
        {
            const broker = RequestAbortBroker.standalone();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("only chunk");
            }, broker);

            const reader = engine.readable.getReader();

            expect(decodeChunk((await reader.read()).value)).toBe("only chunk");
            expect((await reader.read()).done).toBe(true);
            expect(engine.isEnded).toBe(true);
            expect(broker.signal.aborted).toBe(false);
        });

        test("a producer that writes nothing produces a valid empty body — immediate clean completion", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const engine = StreamedResponseBody.forCallback(async () => {}, broker);

            const reader = engine.readable.getReader();
            const firstRead = await reader.read();

            expect(firstRead.done).toBe(true);
            expect(firstRead.value).toBeUndefined();
            expect(engine.isEnded).toBe(true);
            expect(broker.signal.aborted).toBe(false);
        });

        test("writer.close() ends the stream cleanly, is idempotent, and a write after it throws StreamClosedError", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            let postCloseError: unknown = null;

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("before close");
                stream.close();
                stream.close();

                try
                {
                    await stream.write("after close");
                }
                catch (writeError)
                {
                    postCloseError = writeError;
                }
            }, broker);

            const reader = engine.readable.getReader();

            expect(decodeChunk((await reader.read()).value)).toBe("before close");
            expect((await reader.read()).done).toBe(true);

            // The producer promise settles after the final read — give its
            // continuation a tick before asserting the captured error.
            await sleepMs(5);

            expect(postCloseError).toBeInstanceOf(StreamClosedError);
            expect((postCloseError as StreamClosedError).message).toContain("it has already closed");
            expect((postCloseError as StreamClosedError).code).toBe("http-stream-closed");
            expect(broker.signal.aborted).toBe(false);
        });
    });

    describe("backpressure", () =>
    {
        test("a write to a waiting consumer resolves promptly, but a queued write stays pending until a read finds the queue empty again", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();
            let firstWriteResolved = false;
            let secondWriteResolved = false;

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("chunk one").then(() =>
                {
                    firstWriteResolved = true;
                });

                await stream.write("chunk two").then(() =>
                {
                    secondWriteResolved = true;
                });

                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();

            // The first read is waiting when the chunk is written, so the
            // chunk is handed straight over and the write resolves without
            // needing a further read — an actively-consuming client never
            // throttles the producer.
            expect(decodeChunk((await reader.read()).value)).toBe("chunk one");
            await sleepMs(10);
            expect(firstWriteResolved).toBe(true);

            // "chunk two" was then written with nobody waiting: it queues,
            // and the write promise must stay pending — this is the gate
            // that stops a fast producer buffering unboundedly against a
            // slow client.
            expect(secondWriteResolved).toBe(false);

            // Draining the queued chunk alone is not renewed demand: the
            // writer stays parked until the consumer asks for data the
            // queue cannot satisfy.
            expect(decodeChunk((await reader.read()).value)).toBe("chunk two");
            await sleepMs(10);
            expect(secondWriteResolved).toBe(false);

            // A further read against the now-empty queue signals demand —
            // the pull it triggers wakes the parked writer.
            const finalRead = reader.read();
            await sleepMs(10);
            expect(secondWriteResolved).toBe(true);

            producerGate.resolve();
            expect((await finalRead).done).toBe(true);
        });
    });

    describe("producer failure", () =>
    {
        test("a throw before any chunk rejects the read with the thrown error, leaves the signal unaborted, and logs exactly one HTTP error entry", async () =>
        {
            const { transport, restore } = installCapturingLogger();

            try
            {
                const broker = RequestAbortBroker.standalone();
                const producerFailure = new Error("producer exploded before writing");

                const engine = StreamedResponseBody.forCallback(async () =>
                {
                    throw producerFailure;
                }, broker);

                const reader = engine.readable.getReader();
                let caughtError: unknown = null;

                try
                {
                    await reader.read();
                }
                catch (readError)
                {
                    caughtError = readError;
                }

                expect(caughtError).toBe(producerFailure);
                expect(broker.signal.aborted).toBe(false);

                await flushTestLogger();

                const errorRecords = httpRecordsAtLevel(transport, LogLevel.ERROR);
                expect(errorRecords).toHaveLength(1);
                expect(errorRecords[0]?.message).toContain("producer failed after headers were sent");
                expect(errorRecords[0]?.context["error"]).toBe("producer exploded before writing");
            }
            finally
            {
                restore();
            }
        });

        test("a throw after chunks delivers them first, then errors the stream — never a clean completion", async () =>
        {
            const { transport, restore } = installCapturingLogger();

            try
            {
                const broker = RequestAbortBroker.standalone();
                const producerFailure = new Error("exploded mid-stream");

                const engine = StreamedResponseBody.forCallback(async (stream) =>
                {
                    await stream.write("alpha");
                    await stream.write("beta");
                    throw producerFailure;
                }, broker);

                const reader = engine.readable.getReader();

                expect(decodeChunk((await reader.read()).value)).toBe("alpha");
                expect(decodeChunk((await reader.read()).value)).toBe("beta");

                let caughtError: unknown = null;
                let observedCleanCompletion = false;

                try
                {
                    const finalRead = await reader.read();
                    observedCleanCompletion = finalRead.done;
                }
                catch (readError)
                {
                    caughtError = readError;
                }

                // controller.error(), never close(): a truncated body must
                // be detectable, not stamped complete.
                expect(observedCleanCompletion).toBe(false);
                expect(caughtError).toBe(producerFailure);
                expect(broker.signal.aborted).toBe(false);

                await flushTestLogger();
                expect(httpRecordsAtLevel(transport, LogLevel.ERROR)).toHaveLength(1);
            }
            finally
            {
                restore();
            }
        });

        test("a rejection after the writer already closed the stream is quiet — one debug entry, no error entry, body still cleanly complete", async () =>
        {
            const { transport, restore } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const broker = RequestAbortBroker.standalone();

                const engine = StreamedResponseBody.forCallback(async (stream) =>
                {
                    await stream.write("payload");
                    stream.close();
                    throw new Error("late unwind after close");
                }, broker);

                const reader = engine.readable.getReader();

                expect(decodeChunk((await reader.read()).value)).toBe("payload");
                expect((await reader.read()).done).toBe(true);

                await sleepMs(5);
                await flushTestLogger();

                expect(httpRecordsAtLevel(transport, LogLevel.ERROR)).toHaveLength(0);

                const debugRecords = httpRecordsAtLevel(transport, LogLevel.DEBUG);
                expect(debugRecords).toHaveLength(1);
                expect(debugRecords[0]?.message).toContain("after the stream had already ended");
                expect(broker.signal.aborted).toBe(false);
            }
            finally
            {
                restore();
            }
        });

        test("a throw after the broker has aborted is logged at debug level (client-disconnect variant), and the stream still errors", async () =>
        {
            const { transport, restore } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const broker = RequestAbortBroker.standalone();
                const producerGate = deferred();
                const producerFailure = new Error("unwind after disconnect");

                const engine = StreamedResponseBody.forCallback(async (stream) =>
                {
                    await stream.write("first");
                    await producerGate.promise;
                    throw producerFailure;
                }, broker);

                const reader = engine.readable.getReader();
                expect(decodeChunk((await reader.read()).value)).toBe("first");

                // The disconnect evidence arrives while the stream is still
                // open — the subsequent producer throw is its unwind, not a
                // server-side bug, so it must not be reported as an error.
                broker.abortForClientDisconnect();
                producerGate.resolve();

                let caughtError: unknown = null;

                try
                {
                    await reader.read();
                }
                catch (readError)
                {
                    caughtError = readError;
                }

                expect(caughtError).toBe(producerFailure);

                await flushTestLogger();

                expect(httpRecordsAtLevel(transport, LogLevel.ERROR)).toHaveLength(0);

                const debugRecords = httpRecordsAtLevel(transport, LogLevel.DEBUG);
                expect(debugRecords).toHaveLength(1);
                expect(debugRecords[0]?.message).toContain("after the client disconnected");
            }
            finally
            {
                restore();
            }
        });
    });

    describe("consumer cancellation", () =>
    {
        test("cancelling with an arbitrary reason aborts the broker with the client-disconnect AbortError", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("streaming");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("streaming");

            await reader.cancel("client walked away");

            expect(broker.signal.aborted).toBe(true);

            const abortReason = broker.signal.reason as DOMException;
            expect(abortReason).toBeInstanceOf(DOMException);
            expect(abortReason.name).toBe("AbortError");
            expect(abortReason.message).toContain("client disconnected");
            expect(abortReason.message).not.toContain("heartbeat");

            producerGate.resolve();
        });

        test("cancelling with no reason at all is still a client disconnect", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("streaming");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            await reader.read();

            // A bare cancel() carries reason undefined — only the sentinel
            // instance is a framework discard; everything else aborts.
            await reader.cancel();

            expect(broker.signal.aborted).toBe(true);
            expect((broker.signal.reason as DOMException).message).toContain("client disconnected");

            producerGate.resolve();
        });

        test("cancelling with the discard sentinel releases without aborting, wakes a blocked producer, and its next write throws StreamClosedError", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerFinished = deferred();
            let blockedWriteError: unknown = null;

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("one");
                // This write fills the queue and blocks on backpressure —
                // the discard must wake it rather than leave it pending.
                await stream.write("two");

                try
                {
                    await stream.write("three");
                }
                catch (writeError)
                {
                    blockedWriteError = writeError;
                }

                producerFinished.resolve();
            }, broker);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("one");

            // Let the producer reach the blocked second write.
            await sleepMs(10);

            await reader.cancel(StreamedResponseBody.bodyDiscardedReason);
            await producerFinished.promise;

            expect(blockedWriteError).toBeInstanceOf(StreamClosedError);
            expect((blockedWriteError as StreamClosedError).message).toContain("it has already closed");
            expect(broker.signal.aborted).toBe(false);
            expect(engine.isEnded).toBe(true);
        });

        test("the discard sentinel is compared by identity — a lookalike DOMException with the same message still counts as a disconnect", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("streaming");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            await reader.read();

            const lookalikeSentinel = new DOMException(
                StreamedResponseBody.bodyDiscardedReason.message,
                "AbortError"
            );

            await reader.cancel(lookalikeSentinel);

            expect(broker.signal.aborted).toBe(true);
            expect((broker.signal.reason as DOMException).message).toContain("client disconnected");

            producerGate.resolve();
        });

        test("the engine-level writeChunk guard rejects with StreamClosedError after cancellation — defence in depth beneath the writer's own check", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("streaming");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            await reader.read();
            await reader.cancel("gone");

            let lateWriteError: unknown = null;

            try
            {
                await engine.writeChunk("late chunk");
            }
            catch (writeError)
            {
                lateWriteError = writeError;
            }

            expect(lateWriteError).toBeInstanceOf(StreamClosedError);

            if (!(lateWriteError instanceof StreamClosedError))
            {
                throw new Error("unreachable");
            }

            // The closed-stream guard specifically — not some other
            // rejection the cancelled stream might surface.
            expect(lateWriteError.code).toBe("http-stream-closed");
            expect(lateWriteError.message).toContain("it has already closed");

            producerGate.resolve();
        });
    });

    describe("broker release at terminal states", () =>
    {
        // Every terminal state must call broker.release() — detaching the
        // native disconnect listener so a long-lived native signal cannot
        // fire disconnect cleanup for a request whose stream already ended.
        // The probe in every case: reach the terminal state, THEN abort the
        // native controller, and assert the composite signal stayed quiet.
        test("clean producer completion releases the broker — a native abort after the last chunk never fires the composite signal", async () =>
        {
            const { controller, broker } = nativeBrokeredRequest();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("whole body");
            }, broker);

            const reader = engine.readable.getReader();

            expect(decodeChunk((await reader.read()).value)).toBe("whole body");
            expect((await reader.read()).done).toBe(true);

            controller.abort();

            expect(broker.signal.aborted).toBe(false);
            expect(broker.isAborted).toBe(false);
        });

        test("an explicit writer close() releases the broker even while the producer is still running", async () =>
        {
            const { controller, broker } = nativeBrokeredRequest();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("first");
                stream.close();
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();

            expect(decodeChunk((await reader.read()).value)).toBe("first");
            expect((await reader.read()).done).toBe(true);

            // The producer is still parked — the close alone must have
            // detached the native listener.
            controller.abort();

            expect(broker.signal.aborted).toBe(false);

            producerGate.resolve();
        });

        test("a sentinel discard releases the broker — a native abort after the discard never fires the composite signal", async () =>
        {
            const { controller, broker } = nativeBrokeredRequest();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("never sent");
            }, broker);

            await engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
            controller.abort();

            expect(broker.signal.aborted).toBe(false);
        });

        test("a producer failure releases the broker — the errored stream detaches the native listener too", async () =>
        {
            const { restore } = installCapturingLogger();

            try
            {
                const { controller, broker } = nativeBrokeredRequest();
                const producerFailure = new Error("producer exploded mid-stream");

                const engine = StreamedResponseBody.forCallback(async (stream) =>
                {
                    await stream.write("first");
                    throw producerFailure;
                }, broker);

                const reader = engine.readable.getReader();
                expect(decodeChunk((await reader.read()).value)).toBe("first");

                let caughtError: unknown = null;

                try
                {
                    await reader.read();
                }
                catch (readError)
                {
                    caughtError = readError;
                }

                expect(caughtError).toBe(producerFailure);

                controller.abort();

                expect(broker.signal.aborted).toBe(false);
            }
            finally
            {
                restore();
            }
        });

        test("a non-sentinel consumer cancel aborts with the disconnect reason and releases — a later native abort cannot replace that reason", async () =>
        {
            const { controller, broker } = nativeBrokeredRequest();
            const abortObservation = observeAbortReason(broker.signal);
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("streaming");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            await reader.read();

            await reader.cancel("client walked away");

            expect(broker.signal.aborted).toBe(true);

            const reasonFromCancel = abortObservation.reason() as DOMException;
            expect(reasonFromCancel).toBeInstanceOf(DOMException);
            expect(reasonFromCancel.message).toContain("client disconnected");

            controller.abort();

            // Identity pin: the reason is still the cancel's disconnect
            // reason — the native abort after release changed nothing.
            expect(broker.signal.reason).toBe(reasonFromCancel);

            producerGate.resolve();
        });
    });

    describe("relay mode (forSource)", () =>
    {
        test("relays chunks in order — strings UTF-8 encoded, bytes untouched — and upstream close completes the response", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const binaryChunk = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);

            const source = new ReadableStream<Uint8Array | string>({
                start: function(controller)
                {
                    controller.enqueue("héllo");
                    controller.enqueue(binaryChunk);
                    controller.close();
                },
            });

            const engine = StreamedResponseBody.forSource(source, broker);
            const reader = engine.readable.getReader();

            const firstRead = await reader.read();
            expect(Array.from(firstRead.value ?? [])).toEqual(Array.from(utf8Encoder.encode("héllo")));

            const secondRead = await reader.read();
            expect(Array.from(secondRead.value ?? [])).toEqual([0xde, 0xad, 0xbe, 0xef]);

            expect((await reader.read()).done).toBe(true);
            expect(broker.signal.aborted).toBe(false);
        });

        test("consumer cancellation mid-relay cancels the upstream reader with the verbatim reason and aborts the broker", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const abortObservation = observeAbortReason(broker.signal);
            const disconnectReason = new Error("browser tab closed");
            let recordedSourceCancelReason: unknown = null;

            const source = new ReadableStream<Uint8Array | string>({
                start: function(controller)
                {
                    controller.enqueue("first");
                    // Stays open — the relay loop is mid-read when the
                    // consumer cancels.
                },
                cancel: function(reason)
                {
                    recordedSourceCancelReason = reason;
                },
            });

            const engine = StreamedResponseBody.forSource(source, broker);
            const reader = engine.readable.getReader();

            expect(decodeChunk((await reader.read()).value)).toBe("first");

            // Let the relay loop reach its pending upstream read.
            await sleepMs(10);

            await reader.cancel(disconnectReason);
            await sleepMs(10);

            expect(recordedSourceCancelReason).toBe(disconnectReason);
            expect(broker.signal.aborted).toBe(true);
            expect((abortObservation.reason() as DOMException).message).toContain("client disconnected");
        });

        test("a sentinel discard before consumption cancels the still-unlocked source with the sentinel and never aborts", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            let recordedSourceCancelReason: unknown = null;

            const source = new ReadableStream<Uint8Array | string>({
                cancel: function(reason)
                {
                    recordedSourceCancelReason = reason;
                },
            });

            const engine = StreamedResponseBody.forSource(source, broker);

            // Same tick as construction: consumption never began, so the
            // relay has not locked the source — the discard must cancel it
            // directly, passing the sentinel through by identity.
            await engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
            await sleepMs(10);

            expect(recordedSourceCancelReason).toBe(StreamedResponseBody.bodyDiscardedReason);
            expect(broker.signal.aborted).toBe(false);
        });

        test("an upstream source erroring mid-relay rejects the response reader, does not abort the broker, and logs one HTTP error entry", async () =>
        {
            const { transport, restore } = installCapturingLogger();

            try
            {
                const broker = RequestAbortBroker.standalone();
                const upstreamFailure = new Error("upstream connection reset");
                let sourceController!: ReadableStreamDefaultController<Uint8Array | string>;

                const source = new ReadableStream<Uint8Array | string>({
                    start: function(controller)
                    {
                        sourceController = controller;
                        controller.enqueue("chunk a");
                    },
                });

                const engine = StreamedResponseBody.forSource(source, broker);
                const reader = engine.readable.getReader();

                expect(decodeChunk((await reader.read()).value)).toBe("chunk a");

                sourceController.error(upstreamFailure);

                let caughtError: unknown = null;

                try
                {
                    await reader.read();
                }
                catch (readError)
                {
                    caughtError = readError;
                }

                // An upstream failure is a producer-side fault, not a
                // client disconnect — the signal must stay quiet.
                expect(caughtError).toBe(upstreamFailure);
                expect(broker.signal.aborted).toBe(false);

                await flushTestLogger();

                const errorRecords = httpRecordsAtLevel(transport, LogLevel.ERROR);
                expect(errorRecords).toHaveLength(1);
                expect(errorRecords[0]?.message).toContain("producer failed after headers were sent");
            }
            finally
            {
                restore();
            }
        });

        test("a source yielding an undefined chunk mid-stream ends as detectable truncation — never as a fake-complete body", async () =>
        {
            const { transport, restore } = installCapturingLogger();

            try
            {
                const broker = RequestAbortBroker.standalone();

                const source = new ReadableStream<Uint8Array | string>({
                    start: function(controller)
                    {
                        controller.enqueue("chunk a");
                        // Deliberate contract violation: an out-of-contract
                        // source hands the relay { done: false, value:
                        // undefined } — e.g. a hand-built userland stream
                        // relayed through the setBody hatch.
                        controller.enqueue(undefined as unknown as string);
                    },
                });

                const engine = StreamedResponseBody.forSource(source, broker);
                const reader = engine.readable.getReader();

                expect(decodeChunk((await reader.read()).value)).toBe("chunk a");

                let caughtError: unknown = null;

                try
                {
                    // The pin: this read must REJECT. Resolving { done:
                    // true } here would stamp the truncated body complete.
                    await reader.read();
                }
                catch (readError)
                {
                    caughtError = readError;
                }

                expect(caughtError).toBeInstanceOf(TypeError);
                expect((caughtError as TypeError).message).toContain("undefined chunk");

                // A contract violation is a producer-side fault, not a
                // client disconnect — the signal stays quiet.
                expect(broker.signal.aborted).toBe(false);

                await flushTestLogger();

                const errorRecords = httpRecordsAtLevel(transport, LogLevel.ERROR);
                expect(errorRecords).toHaveLength(1);
                expect(errorRecords[0]?.message).toContain("producer failed after headers were sent");
            }
            finally
            {
                restore();
            }
        });
    });

    describe("heartbeat", () =>
    {
        // Accepted limitation, recorded deliberately: the heartbeat
        // ENQUEUE-failure branch (writeHeartbeatFrame's catch →
        // abortForHeartbeatFailure) is reachable only via a dead
        // native-socket controller whose enqueue throws while the stream
        // is otherwise live. In-process WHATWG streams cannot produce
        // that state — every in-process termination (close, cancel,
        // error) sets `ended` first, so the guard at the top of
        // writeHeartbeatFrame returns early before any enqueue can
        // throw. The broker-side abortForHeartbeatFailure semantics are
        // pinned in RequestAbortBroker.test.ts; the branch itself stays
        // untested here by decision, not oversight.
        test("heartbeat comment frames flow while the producer writes nothing", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async () =>
            {
                await producerGate.promise;
            }, broker, 20);

            const reader = engine.readable.getReader();

            expect(decodeChunk((await reader.read()).value)).toBe(HEARTBEAT_FRAME);
            expect(decodeChunk((await reader.read()).value)).toBe(HEARTBEAT_FRAME);

            producerGate.resolve();
            expect(await drainToCompletion(reader)).toEqual([]);
            expect(broker.signal.aborted).toBe(false);
        });

        test("heartbeat frames are not gated on backpressure — they accumulate while the consumer stalls", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("tick");
                await producerGate.promise;
            }, broker, 15);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

            // Stall the consumer past several intervals: liveness frames
            // must keep enqueuing even though the queue is already full —
            // the enqueue is what detects a dead connection.
            await sleepMs(80);

            expect(decodeChunk((await reader.read()).value)).toBe(HEARTBEAT_FRAME);
            expect(decodeChunk((await reader.read()).value)).toBe(HEARTBEAT_FRAME);

            producerGate.resolve();

            const remainder = await drainToCompletion(reader);
            expect(remainder.every((frame) => frame === HEARTBEAT_FRAME)).toBe(true);
        });

        test("a heartbeat interval of zero disables heartbeats entirely — no comment frame ever appears", async () =>
        {
            const broker = RequestAbortBroker.standalone();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("one");
                await sleepMs(60);
                await stream.send("two");
            }, broker, 0);

            const reader = engine.readable.getReader();
            const frames = await drainToCompletion(reader);

            expect(frames).toEqual(["data: one\n\n", "data: two\n\n"]);
            expect(frames.some((frame) => frame.includes("heartbeat"))).toBe(false);
        });

        test("Regression: writer close clears the heartbeat timer — the runner would hang on a leaked interval", async () =>
        {
            const broker = RequestAbortBroker.standalone();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("only frame");
                stream.close();
            }, broker, 15);

            const reader = engine.readable.getReader();

            expect(decodeChunk((await reader.read()).value)).toBe("data: only frame\n\n");
            expect((await reader.read()).done).toBe(true);
            expect(broker.signal.aborted).toBe(false);

            // Past several intervals after the close: a still-armed timer
            // would tick into a closed controller here (and pin the runner
            // beyond the suite) — completing cleanly is the assertion.
            await sleepMs(50);
            expect(engine.isEnded).toBe(true);
        });

        test("Regression: consumer cancellation clears the heartbeat timer", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("tick");
                await producerGate.promise;
            }, broker, 15);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

            await reader.cancel("client gone");

            expect(broker.signal.aborted).toBe(true);
            expect(engine.isEnded).toBe(true);

            // Past several intervals after teardown: no tick may fire into
            // the cancelled stream, and no interval may outlive the test.
            await sleepMs(50);

            producerGate.resolve();
        });

        test("Regression: a producer failure clears the heartbeat timer — no heartbeat frame ticks after the stream errors", async () =>
        {
            const { restore } = installCapturingLogger();

            try
            {
                const broker = RequestAbortBroker.standalone();
                const producerFailure = new Error("SSE producer exploded after one event");

                const engine = StreamedResponseBody.forEventStream(async (stream) =>
                {
                    await stream.send("tick");
                    throw producerFailure;
                }, broker, 15);

                const reader = engine.readable.getReader();
                expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

                let caughtError: unknown = null;

                try
                {
                    await reader.read();
                }
                catch (readError)
                {
                    caughtError = readError;
                }

                expect(caughtError).toBe(producerFailure);
                expect(engine.isEnded).toBe(true);

                // Past several intervals after the failure: a leaked timer
                // would tick into the errored controller, and a throwing
                // heartbeat enqueue aborts the broker for heartbeat failure
                // — the signal staying quiet pins that the failure path
                // cleared the timer before any further tick could fire.
                await sleepMs(50);
                expect(broker.signal.aborted).toBe(false);
            }
            finally
            {
                restore();
            }
        });
    });

    describe("signal exposure", () =>
    {
        test("engine.signal is the broker's composite signal — the same instance writers hand to upstream calls", () =>
        {
            const broker = RequestAbortBroker.standalone();
            const engine = StreamedResponseBody.forCallback(async () => {}, broker);

            expect(engine.signal).toBe(broker.signal);

            // Tidy up the armed stream so nothing outlives the test.
            void engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
        });
    });
});
