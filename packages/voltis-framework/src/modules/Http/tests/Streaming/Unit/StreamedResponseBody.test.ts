import { describe, expect, spyOn, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ScopeOutcome } from "#voltis/modules/Container/Types/ScopeOutcome";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { StreamedResponseBody } from "#voltis/modules/Http/Streaming/StreamedResponseBody";
import type { EventStreamHeartbeat } from "#voltis/modules/Http/Streaming/EventStreamHeartbeat";
import { EventStreamClosedError } from "#voltis/modules/Http/Streaming/Errors/EventStreamClosedError";
import { StreamClosedError } from "#voltis/modules/Http/Streaming/Errors/StreamClosedError";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { RequestLogFrame } from "#voltis/modules/Logging/Internal/RequestLogFrame";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";

// Engine failure paths log via log().channel("HTTP") — a global logger must
// exist even in tests that do not install the capturing one.
ensureTestLoggerBootstrapped();

const HEARTBEAT_FRAME = ": heartbeat\n\n";

// The best-effort notice an event stream emits as its last frame when the
// server drains for shutdown. An SSE comment: leading ":" so clients ignore
// the payload, "\n\n" so the frame is terminated.
const SHUTDOWN_FRAME = ": server shutting down\n\n";

// The notice an event stream emits as its last frame when the session it
// was streamed for ends, an SSE comment like the shutdown notice.
const SESSION_ENDED_FRAME = ": session ended\n\n";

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

// The heartbeat is engine-internal with no public surface — a leaked
// interval is exactly the resource nothing outside the engine can witness
// — so the timer-clearing regression tests read it off the private field
// and observe `isRunning` directly.
type HeartbeatOwner = { readonly heartbeat: EventStreamHeartbeat | null };

function readHeartbeat(engine: StreamedResponseBody): EventStreamHeartbeat
{
    const heartbeat = (engine as unknown as HeartbeatOwner).heartbeat;

    if (heartbeat === null)
    {
        throw new Error("The engine under test carries no heartbeat — construct it with forEventStream().");
    }

    return heartbeat;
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
 * later `signal.reason` read — the way userland observes disconnect
 * reasons (a listener, or a signal passed to `fetch`).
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

type ReleaseCountedBroker = {
    readonly broker: RequestAbortBroker;
    readonly releaseCallCount: () => number;
};

/**
 * A standalone broker that counts how many times the engine calls
 * `release()` on it. Release-exactly-once is the request's terminal
 * invariant — the broker itself is idempotent, so only counting the
 * INVOCATIONS can tell a single terminal transition from two that happened
 * to be harmless. The spy calls through, so behaviour is unchanged.
 */
function releaseCountedBroker(): ReleaseCountedBroker
{
    const broker = RequestAbortBroker.standalone();
    const releaseSpy = spyOn(broker, "release");

    return { broker: broker, releaseCallCount: () => releaseSpy.mock.calls.length };
}

/** A request-scope frame of the shape the kernel opens around one request. */
function requestFrame(): RequestScopeFrame
{
    return {
        requestScopedInstanceStore: new RequestScopedInstanceStore(),
        channel: RequestScopeChannel.TEST,
        channelContext: {},
        parentFrame: null,
    };
}

/**
 * Runs `work` as the request `requestId` signed in as `userId`: inside
 * its log frame, with the user's ids attached as the Auth module
 * attaches them, and inside its request-scope frame.
 */
function asRequest<WorkResult>(requestId: string, userId: number, frame: RequestScopeFrame, work: () => WorkResult): WorkResult
{
    return RequestLogFrame.run(requestId, () =>
    {
        RequestLogFrame.attachUserIdsReader(() => ({ userId: userId, impersonatorId: null }));

        return RequestScope.run(frame, work);
    });
}

/** Runs a callback in one async context, as `AsyncLocalStorage.snapshot()` answers. */
type AsyncContextRunner = <CallbackReturn>(callback: () => CallbackReturn) => CallbackReturn;

/**
 * A `ReadableStream` whose underlying source's `pull()` is called in the
 * async context of the stream's reader, which a case names, rather than
 * the context the stream was built in. Bun 1.4.5 restores the building
 * context around those callbacks, which no specification asks of a
 * runtime; this stands in for a runtime that does not, so a case can
 * show what the engine's own re-entry of its armed context does.
 *
 * It stands in for the global `ReadableStream` only while
 * `whileStandingIn()` runs its build, so no other stream is affected.
 */
class ReaderContextReadableStream<ChunkType extends Uint8Array> extends ReadableStream<ChunkType>
{
    public static readonly displayName: string = "ReaderContextReadableStream";

    /** The reader's context for the streams built by the `whileStandingIn()` call that is running. */
    private static readerContextOfStreamsBeingBuilt: AsyncContextRunner | null = null;

    public constructor(underlyingSource: Bun.UnderlyingSource<ChunkType>, strategy?: QueuingStrategy<ChunkType>)
    {
        const runInReaderContext = ReaderContextReadableStream.readerContextOfStreamsBeingBuilt;

        if (runInReaderContext === null)
        {
            throw new Error("A ReaderContextReadableStream was built outside whileStandingIn().");
        }

        const sourcePulledInReaderContext: Bun.UnderlyingSource<ChunkType> = {
            ...underlyingSource,
            pull: (controller) =>
            {
                return runInReaderContext(() => underlyingSource.pull?.(controller));
            },
        };

        super(sourcePulledInReaderContext, strategy);
    }

    /**
     * Runs `build` with this class standing in for the global
     * `ReadableStream`, and puts the runtime's own back before it
     * returns. A stream built meanwhile calls `pull()` through
     * `runInReaderContext`.
     */
    public static whileStandingIn<BuiltType>(runInReaderContext: AsyncContextRunner, build: () => BuiltType): BuiltType
    {
        const runtimeReadableStream: unknown = Reflect.get(globalThis, "ReadableStream");

        ReaderContextReadableStream.readerContextOfStreamsBeingBuilt = runInReaderContext;
        Reflect.set(globalThis, "ReadableStream", ReaderContextReadableStream);

        try
        {
            return build();
        }
        finally
        {
            Reflect.set(globalThis, "ReadableStream", runtimeReadableStream);
            ReaderContextReadableStream.readerContextOfStreamsBeingBuilt = null;
        }
    }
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

        test("a sentinel discard leaves the broker live — the request's abort authority survives a body replacement, so a native abort after the discard still fires the composite signal", async () =>
        {
            // A discard ends the STREAM, not the request: the response is
            // about to carry a replacement body (json() after stream(), an
            // error reset, a re-armed stream), and that replacement still
            // needs client-disconnect delivery and shutdown-drain tracking.
            // Releasing on discard was the regression that made a re-armed
            // event stream invisible to the graceful-shutdown drain.
            const { controller, broker } = nativeBrokeredRequest();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("never sent");
            }, broker);

            await engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
            controller.abort();

            expect(broker.signal.aborted).toBe(true);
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

        test("an upstream whose cancel rejects, cancelled before the relay ever started, is logged at debug and the request still settles", async () =>
        {
            const { transport, restore } = installCapturingLogger();
            log().setLevel(LogLevel.DEBUG);

            try
            {
                const broker = RequestAbortBroker.fromNativeRequest(new Request("https://voltis.test/relay", { method: "GET" }));
                const settledOutcomes: ScopeOutcome[] = [];
                const cancelFailure = new Error("upstream refused the cancel");

                const source = new ReadableStream<Uint8Array | string>({
                    cancel: function(): never
                    {
                        throw cancelFailure;
                    },
                });

                const engine = StreamedResponseBody.forSource(source, broker);
                engine.onRequestSettled((streamOutcome) =>
                {
                    settledOutcomes.push(streamOutcome);
                });

                // Nothing has read the body, so the relay loop never started
                // and the source is cancelled directly.
                engine.endForServerShutdown();

                // The cancel's rejection is handled a turn later.
                await sleepMs(0);
                await flushTestLogger();

                expect(settledOutcomes).toEqual([{ outcome: "failed", reason: "shutdown" }]);

                const debugRecords = httpRecordsAtLevel(transport, LogLevel.DEBUG);
                expect(debugRecords).toHaveLength(1);
                expect(debugRecords[0]?.message).toBe("Cancelling a relayed upstream source failed — the response stream has ended either way.");
                expect(debugRecords[0]?.context).toEqual({ method: "GET", url: "https://voltis.test/relay", error: "upstream refused the cancel" });
            }
            finally
            {
                restore();
            }
        });
    });

    describe("heartbeat", () =>
    {
        // The heartbeat ENQUEUE-failure branch (writeHeartbeatFrame's
        // catch → abortForHeartbeatFailure) is reachable only via a dead
        // native-socket controller whose enqueue throws while the stream
        // is otherwise live. In-process WHATWG streams cannot produce
        // that state — every in-process termination (close, cancel,
        // error) sets `ended` first, so the guard at the top of
        // writeHeartbeatFrame returns early before any enqueue can
        // throw. The onRequestSettled cases reach the branch by putting
        // a controller whose enqueue throws in place of the stream's own,
        // as a dead socket's does; the broker-side
        // abortForHeartbeatFailure semantics are pinned in
        // RequestAbortBroker.test.ts.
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
            const closeGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("only frame");
                await closeGate.promise;
                stream.close();
            }, broker, 15);

            const reader = engine.readable.getReader();

            expect(decodeChunk((await reader.read()).value)).toBe("data: only frame\n\n");

            // The first pull armed the interval, and the producer is parked
            // on the gate — a race-free window to pin the precondition, so
            // the "not running" below can never be vacuously green.
            expect(readHeartbeat(engine).isRunning).toBe(true);

            closeGate.resolve();

            expect((await reader.read()).done).toBe(true);
            expect(broker.signal.aborted).toBe(false);

            // The direct observation: close cleared the interval itself,
            // not merely silenced the frames it would have written.
            expect(readHeartbeat(engine).isRunning).toBe(false);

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

            // The first pull armed the interval, and the producer is parked
            // on the gate — a race-free window to pin the precondition.
            expect(readHeartbeat(engine).isRunning).toBe(true);

            await reader.cancel("client gone");

            expect(broker.signal.aborted).toBe(true);
            expect(engine.isEnded).toBe(true);

            // The direct observation: cancellation cleared the interval.
            expect(readHeartbeat(engine).isRunning).toBe(false);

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
                const failureGate = deferred();

                const engine = StreamedResponseBody.forEventStream(async (stream) =>
                {
                    await stream.send("tick");
                    await failureGate.promise;
                    throw producerFailure;
                }, broker, 15);

                const reader = engine.readable.getReader();
                expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

                // The first pull armed the interval, and the producer is
                // parked on the gate — a race-free window to pin the
                // precondition before the failure is released.
                expect(readHeartbeat(engine).isRunning).toBe(true);

                failureGate.resolve();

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

                // The direct observation: the failure path cleared the
                // interval itself.
                expect(readHeartbeat(engine).isRunning).toBe(false);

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

    describe("stream kind classification (isEventStream)", () =>
    {
        // The shutdown drain reads this to decide HOW a live stream ends:
        // an event stream closes cleanly after a final comment frame, a
        // finite one is errored so a cut-off body stays detectably
        // truncated. Misclassify either way and a client is lied to.
        test("forEventStream is an event stream at the framework's default interval AND at 0, where the heartbeat never ticks", async () =>
        {
            const tickingEngine = StreamedResponseBody.forEventStream(
                async () => {},
                RequestAbortBroker.standalone(),
                15_000
            );
            const heartbeatlessEngine = StreamedResponseBody.forEventStream(
                async () => {},
                RequestAbortBroker.standalone(),
                0
            );

            expect(tickingEngine.isEventStream).toBe(true);
            // The boundary case: the kind belongs to the STREAM, not to the
            // heartbeat schedule. A per-route `heartbeatIntervalMs: 0`
            // silences the ticks, and the response is still SSE.
            expect(heartbeatlessEngine.isEventStream).toBe(true);

            await tickingEngine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
            await heartbeatlessEngine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
        });

        test("forCallback is a finite stream — a chunk producer is never classified as SSE", async () =>
        {
            const engine = StreamedResponseBody.forCallback(async () => {}, RequestAbortBroker.standalone());

            expect(engine.isEventStream).toBe(false);

            await engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
        });

        test("forSource is a finite stream — a relayed upstream body is never classified as SSE", async () =>
        {
            const engine = StreamedResponseBody.forSource(
                new ReadableStream<Uint8Array | string>({}),
                RequestAbortBroker.standalone()
            );

            expect(engine.isEventStream).toBe(false);

            await engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);
        });
    });

    describe("endForServerShutdown — event streams close cleanly", () =>
    {
        // Accepted limitation, recorded deliberately: the catch around the
        // controller teardown (an already-terminal controller → one DEBUG
        // entry rather than a swallowed throw) is unreachable from
        // in-process WHATWG streams. Every in-process termination — writer
        // close, producer completion, consumer cancel, producer failure —
        // sets `ended` first, so the guard at the top of
        // endForServerShutdown returns before any enqueue or close can
        // throw. Only a dead native socket controller reaches it. The
        // branch stays untested here by decision, not oversight.
        test("a consumed event stream receives the final ': server shutting down' comment frame and THEN a clean close", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("tick");
                await producerGate.promise;
            }, broker, 0);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

            engine.endForServerShutdown();

            const shutdownRead = await reader.read();
            expect(shutdownRead.done).toBe(false);
            // Exact bytes, not just the decoded text: the leading ":" is
            // what makes this an SSE comment the client ignores, and the
            // "\n\n" is what terminates the frame. Lose either and the
            // client sees a malformed event instead of a benign notice.
            expect(Array.from(shutdownRead.value ?? [])).toEqual(Array.from(utf8Encoder.encode(SHUTDOWN_FRAME)));

            // Clean close, never an error: SSE is open-ended by design, so
            // a closed stream IS a complete response and EventSource
            // clients reconnect onto the replacement process.
            expect((await reader.read()).done).toBe(true);
            expect(engine.isEnded).toBe(true);
            expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);

            producerGate.resolve();
        });

        test("an armed-but-never-consumed event stream closes with NO final frame — an unread body has no client to receive one", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            let producerInvoked = false;

            const engine = StreamedResponseBody.forEventStream(async () =>
            {
                producerInvoked = true;
            }, broker, 0);

            engine.endForServerShutdown();

            const reader = engine.readable.getReader();
            const firstRead = await reader.read();

            // done on the FIRST read: the producer-started guard skipped
            // the comment frame, so nothing at all sits in the queue.
            expect(firstRead.done).toBe(true);
            expect(firstRead.value).toBeUndefined();
            expect(producerInvoked).toBe(false);
            expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
            expect(releaseCallCount()).toBe(1);
        });

        test("the final frame is not gated on backpressure — it lands behind chunks already queued against a stalled consumer, still ahead of the close", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerFinished = deferred();
            let postShutdownSendError: unknown = null;

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("one");
                // Fills the queue against a consumer that has stopped
                // reading — this send parks on backpressure until the
                // shutdown teardown wakes it.
                await stream.send("two");

                try
                {
                    await stream.send("three");
                }
                catch (sendError)
                {
                    postShutdownSendError = sendError;
                }

                producerFinished.resolve();
            }, broker, 0);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: one\n\n");

            // Let the producer reach the parked second send.
            await sleepMs(10);

            engine.endForServerShutdown();
            await producerFinished.promise;

            // The already-queued event still arrives, then the shutdown
            // notice, then the clean close — nothing dropped, nothing
            // reordered.
            expect(await drainToCompletion(reader)).toEqual(["data: two\n\n", SHUTDOWN_FRAME]);

            // The woken producer's NEXT send finds a closed stream — the
            // event-stream closed guard specifically, not some other
            // rejection a torn-down stream might surface.
            expect(postShutdownSendError).toBeInstanceOf(EventStreamClosedError);

            if (!(postShutdownSendError instanceof EventStreamClosedError))
            {
                throw new Error("unreachable");
            }

            expect(postShutdownSendError.code).toBe("http-event-stream-closed");
        });

        test("Regression: shutting an event stream down clears the heartbeat timer — no tick fires into the closed stream", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async () =>
            {
                await producerGate.promise;
            }, broker, 15);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe(HEARTBEAT_FRAME);

            // The frame above proves the interval genuinely armed and
            // ticked; the producer is parked, so the window is race-free.
            expect(readHeartbeat(engine).isRunning).toBe(true);

            engine.endForServerShutdown();

            expect(await drainToCompletion(reader)).toEqual([SHUTDOWN_FRAME]);

            // The direct observation: the shutdown path cleared the
            // interval itself.
            expect(readHeartbeat(engine).isRunning).toBe(false);

            // Past several intervals after the shutdown: a surviving timer
            // would tick into the closed controller (and pin the runner
            // beyond the suite) — completing quietly is the assertion.
            await sleepMs(50);
            expect(engine.isEnded).toBe(true);
            expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);

            producerGate.resolve();
        });
    });

    describe("endForServerShutdown — finite streams are errored, never closed", () =>
    {
        test("a callback stream's next read REJECTS with the shutdown sentinel — a cut-off body is never stamped complete", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("first half of the download");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("first half of the download");

            engine.endForServerShutdown();

            let caughtError: unknown = null;
            let observedCleanCompletion = false;

            try
            {
                observedCleanCompletion = (await reader.read()).done;
            }
            catch (readError)
            {
                caughtError = readError;
            }

            // controller.error(), never close(): the truncation doctrine
            // that separates a finite body from an SSE stream. A clean
            // `done` here would tell the client it has the whole file.
            expect(observedCleanCompletion).toBe(false);
            // Identity, not shape: the error carries the one shared
            // shutdown sentinel, so a consumer can tell a drain apart from
            // a client disconnect or an upstream fault.
            expect(caughtError).toBe(RequestAbortBroker.serverShutdownReason);
            expect(engine.isEnded).toBe(true);

            producerGate.resolve();
        });
    });

    describe("endForServerShutdown — relayed sources", () =>
    {
        test("aborts the request signal BEFORE tearing the wire down, then cancels the locked upstream reader — in that order", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const observedOrder: string[] = [];
            let recordedSourceCancelReason: unknown = null;

            broker.signal.addEventListener("abort", () =>
            {
                observedOrder.push("request-signal-aborted");
            });

            const source = new ReadableStream<Uint8Array | string>({
                start: function(controller)
                {
                    controller.enqueue("first");
                    // Stays open, so the relay loop is parked mid-read and
                    // still holds the source's reader lock when the
                    // shutdown lands.
                },
                cancel: function(reason)
                {
                    recordedSourceCancelReason = reason;
                    observedOrder.push("upstream-source-cancelled");
                },
            });

            const engine = StreamedResponseBody.forSource(source, broker);
            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("first");

            // Let the relay loop reach its pending upstream read.
            await sleepMs(10);

            const pendingRead = reader.read();
            engine.endForServerShutdown();

            let caughtError: unknown = null;

            try
            {
                await pendingRead;
            }
            catch (readError)
            {
                caughtError = readError;
                observedOrder.push("consumer-observed-termination");
            }

            // The signal fires first so a producer awaiting it stops its
            // upstream work while the wire is still intact; the upstream is
            // released next, and only then does the consumer see the end.
            expect(observedOrder).toEqual([
                "request-signal-aborted",
                "upstream-source-cancelled",
                "consumer-observed-termination",
            ]);
            expect(recordedSourceCancelReason).toBe(RequestAbortBroker.serverShutdownReason);
            expect(caughtError).toBe(RequestAbortBroker.serverShutdownReason);
        });

        test("cancels a still-unlocked source when the relay never started — an unread body still releases its upstream", async () =>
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

            // Same tick as construction: the producer is lazy, so the relay
            // has not locked the source — cancellation goes to it directly
            // rather than through a reader.
            engine.endForServerShutdown();
            await sleepMs(10);

            expect(recordedSourceCancelReason).toBe(RequestAbortBroker.serverShutdownReason);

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

            expect(caughtError).toBe(RequestAbortBroker.serverShutdownReason);
        });

        test("a broker already aborted by a client disconnect keeps its ORIGINAL reason on the wire — the teardown reads the signal's live reason, not the shutdown sentinel", async () =>
        {
            // Reachable in production: the drain-deadline fan-out reaches a
            // live stream whose client already vanished. The broker aborted
            // with the disconnect reason (first abort wins), but the stream
            // lives on — the engine aborts its signal, it does not listen
            // to it — so the teardown must propagate the reason the signal
            // actually carries. Hard-coding the shutdown sentinel instead
            // would relabel a disconnect as a drain.
            const broker = RequestAbortBroker.standalone();
            let recordedSourceCancelReason: unknown = null;

            const source = new ReadableStream<Uint8Array | string>({
                start: function(controller)
                {
                    controller.enqueue("first chunk");
                },
                cancel: function(reason)
                {
                    recordedSourceCancelReason = reason;
                },
            });

            const engine = StreamedResponseBody.forSource(source, broker);
            const reader = engine.readable.getReader();

            // The relay is live and consuming before the disconnect lands.
            expect(decodeChunk((await reader.read()).value)).toBe("first chunk");

            broker.abortForClientDisconnect();
            const clientDisconnectReason = broker.signal.reason;
            expect(clientDisconnectReason).not.toBe(RequestAbortBroker.serverShutdownReason);

            engine.endForServerShutdown();

            const readRejection = await reader.read().then(
                () => null,
                (readError: unknown) => readError
            );

            expect(readRejection).toBe(clientDisconnectReason);
            expect(readRejection).not.toBe(RequestAbortBroker.serverShutdownReason);

            await sleepMs(10);
            expect(recordedSourceCancelReason).toBe(clientDisconnectReason);
        });

        test("an upstream whose cancel() throws cannot stall the drain — the wire is still errored with the sentinel and the broker released once", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();

            const source = new ReadableStream<Uint8Array | string>({
                start: function(controller)
                {
                    controller.enqueue("first");
                },
                cancel: function()
                {
                    // A relayed body is arbitrary userland / upstream code:
                    // it may refuse to be cancelled. The drain must finish
                    // this request regardless — shutdown cannot be held
                    // hostage by one misbehaving source.
                    throw new Error("upstream refused to be cancelled");
                },
            });

            const engine = StreamedResponseBody.forSource(source, broker);
            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("first");

            // Let the relay loop park on its upstream read, so cancellation
            // goes through the locked reader rather than the source direct.
            await sleepMs(10);

            engine.endForServerShutdown();

            let caughtError: unknown = null;

            try
            {
                await reader.read();
            }
            catch (readError)
            {
                caughtError = readError;
            }

            expect(caughtError).toBe(RequestAbortBroker.serverShutdownReason);
            expect(engine.isEnded).toBe(true);
            expect(releaseCallCount()).toBe(1);
        });
    });

    describe("endForServerShutdown — idempotency and release accounting", () =>
    {
        test("calling it twice releases the broker exactly once and enqueues only one shutdown frame", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("tick");
                await producerGate.promise;
            }, broker, 0);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

            engine.endForServerShutdown();
            engine.endForServerShutdown();

            expect(await drainToCompletion(reader)).toEqual([SHUTDOWN_FRAME]);
            expect(releaseCallCount()).toBe(1);

            producerGate.resolve();
        });

        test("a re-entrant call from an abort listener on the request signal is a no-op — one frame, one release", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("tick");
                await producerGate.promise;
            }, broker, 0);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

            // Userland observes shutdown exactly this way — a listener on
            // request.signal. Calling back into the engine from inside the
            // abort dispatch re-enters mid-teardown, before the wire has
            // been closed.
            broker.signal.addEventListener("abort", () =>
            {
                engine.endForServerShutdown();
            });

            engine.endForServerShutdown();

            expect(await drainToCompletion(reader)).toEqual([SHUTDOWN_FRAME]);
            expect(releaseCallCount()).toBe(1);

            producerGate.resolve();
        });

        test("after an explicit writer close() it is a no-op — one release overall, and the signal never fires the shutdown sentinel", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("complete body");
                stream.close();
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("complete body");
            expect((await reader.read()).done).toBe(true);

            engine.endForServerShutdown();

            expect(releaseCallCount()).toBe(1);
            // A stream that already finished is not a casualty of the
            // drain: its signal must stay quiet so userland disconnect
            // cleanup never runs for a completed request.
            expect(broker.signal.aborted).toBe(false);

            producerGate.resolve();
        });

        test("after natural producer completion it is a no-op — one release overall, and the signal stays quiet", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("whole body");
            }, broker);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("whole body");
            expect((await reader.read()).done).toBe(true);

            engine.endForServerShutdown();

            expect(releaseCallCount()).toBe(1);
            expect(broker.signal.aborted).toBe(false);
        });

        test("after a consumer cancel it is a no-op — the client-disconnect reason survives and the release count stays at one", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("streaming");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            await reader.read();
            await reader.cancel("client walked away");

            engine.endForServerShutdown();

            expect(releaseCallCount()).toBe(1);
            // A request that had already disconnected must not be
            // re-labelled a shutdown casualty — the reason the producer
            // reads is still the disconnect one.
            expect(broker.signal.reason).not.toBe(RequestAbortBroker.serverShutdownReason);
            expect((broker.signal.reason as DOMException).message).toContain("client disconnected");

            producerGate.resolve();
        });

        test("after a producer failure it is a no-op — one release overall, and the signal stays quiet", async () =>
        {
            const { restore } = installCapturingLogger();

            try
            {
                const { broker, releaseCallCount } = releaseCountedBroker();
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

                engine.endForServerShutdown();

                expect(releaseCallCount()).toBe(1);
                // A server-side fault is not a disconnect and not a drain
                // casualty — the signal never fired and must not start now.
                expect(broker.signal.aborted).toBe(false);
            }
            finally
            {
                restore();
            }
        });
    });

    describe("endForSessionEnd — event streams close cleanly", () =>
    {
        test("a consumed event stream receives the final ': session ended' comment frame and then a clean close, its signal aborted with the session-ended reason", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("tick");
                await producerGate.promise;
            }, broker, 0);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

            engine.endForSessionEnd();

            const finalRead = await reader.read();
            expect(Array.from(finalRead.value ?? [])).toEqual(Array.from(utf8Encoder.encode(SESSION_ENDED_FRAME)));

            // A clean close, so an EventSource client reconnects, and that
            // request is answered as any request of an ended session is.
            expect((await reader.read()).done).toBe(true);
            expect(engine.isEnded).toBe(true);
            expect(broker.signal.reason).toBe(RequestAbortBroker.sessionEndedReason);

            producerGate.resolve();
        });

        test("an armed-but-never-consumed event stream closes with no final frame, its producer never started, and the request released once", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            let producerInvoked = false;

            const engine = StreamedResponseBody.forEventStream(async () =>
            {
                producerInvoked = true;
            }, broker, 0);

            engine.endForSessionEnd();

            const firstRead = await engine.readable.getReader().read();

            expect(firstRead.done).toBe(true);
            expect(producerInvoked).toBe(false);
            expect(broker.signal.reason).toBe(RequestAbortBroker.sessionEndedReason);
            expect(releaseCallCount()).toBe(1);
        });

        test("the producer's signal is aborted with the session-ended reason, and its next send finds the stream closed", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();
            const producerFinished = deferred();
            const observedReason = observeAbortReason(broker.signal);
            let postEndingSendError: unknown = null;

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("one");
                await producerGate.promise;

                try
                {
                    await stream.send("after the ending");
                }
                catch (sendError)
                {
                    postEndingSendError = sendError;
                }

                producerFinished.resolve();
            }, broker, 0);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: one\n\n");

            engine.endForSessionEnd();
            producerGate.resolve();
            await producerFinished.promise;

            expect(observedReason.reason()).toBe(RequestAbortBroker.sessionEndedReason);
            expect(postEndingSendError).toBeInstanceOf(EventStreamClosedError);
            expect(await drainToCompletion(reader)).toEqual([SESSION_ENDED_FRAME]);
        });
    });

    describe("endForSessionEnd — finite streams are errored, never closed", () =>
    {
        test("a callback stream's next read rejects with the session-ended reason, so a body cut off part way is never taken as complete", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("first half of the download");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("first half of the download");

            engine.endForSessionEnd();

            let caughtError: unknown = null;
            let observedCleanCompletion = false;

            try
            {
                observedCleanCompletion = (await reader.read()).done;
            }
            catch (readError)
            {
                caughtError = readError;
            }

            expect(observedCleanCompletion).toBe(false);
            expect(caughtError).toBe(RequestAbortBroker.sessionEndedReason);
            expect(engine.isEnded).toBe(true);

            producerGate.resolve();
        });

        test("a relayed source has its upstream reader cancelled with the session-ended reason, and the next read rejects with it", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            let recordedSourceCancelReason: unknown = null;

            const source = new ReadableStream<Uint8Array | string>({
                start: function(controller)
                {
                    controller.enqueue("first");
                },
                cancel: function(reason)
                {
                    recordedSourceCancelReason = reason;
                },
            });

            const engine = StreamedResponseBody.forSource(source, broker);
            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("first");

            const pendingRead = reader.read().then(
                () => null,
                (readError: unknown) => readError
            );

            engine.endForSessionEnd();

            expect(await pendingRead).toBe(RequestAbortBroker.sessionEndedReason);
            expect(recordedSourceCancelReason).toBe(RequestAbortBroker.sessionEndedReason);
        });
    });

    describe("endForSessionEnd — idempotent, and the request released once", () =>
    {
        test("calling it twice releases the request once and sends one final frame", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("tick");
                await producerGate.promise;
            }, broker, 0);

            const reader = engine.readable.getReader();
            expect(decodeChunk((await reader.read()).value)).toBe("data: tick\n\n");

            engine.endForSessionEnd();
            engine.endForSessionEnd();

            expect(await drainToCompletion(reader)).toEqual([SESSION_ENDED_FRAME]);
            expect(releaseCallCount()).toBe(1);

            producerGate.resolve();
        });

        test("after the server's shutdown has ended the stream it changes nothing: one release, and the shutdown's reason stands", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("tick");
                await producerGate.promise;
            }, broker, 0);

            const reader = engine.readable.getReader();
            await reader.read();

            engine.endForServerShutdown();
            engine.endForSessionEnd();

            expect(await drainToCompletion(reader)).toEqual([SHUTDOWN_FRAME]);
            expect(releaseCallCount()).toBe(1);
            expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);

            producerGate.resolve();
        });

        test("once it has ended the stream, the server's shutdown changes nothing: the session-ended reason stands", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const engine = StreamedResponseBody.forEventStream(async () => undefined, broker, 0);

            engine.endForSessionEnd();
            engine.endForServerShutdown();

            expect(releaseCallCount()).toBe(1);
            expect(broker.signal.reason).toBe(RequestAbortBroker.sessionEndedReason);
        });

        test("after the writer closed the stream it changes nothing: one release, and the signal never fires", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("complete body");
                stream.close();
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            await reader.read();
            expect((await reader.read()).done).toBe(true);

            engine.endForSessionEnd();

            expect(releaseCallCount()).toBe(1);
            expect(broker.signal.aborted).toBe(false);

            producerGate.resolve();
        });

        test("after the producer completed it changes nothing: one release, and the signal never fires", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("whole body");
            }, broker);

            await drainToCompletion(engine.readable.getReader());

            engine.endForSessionEnd();

            expect(releaseCallCount()).toBe(1);
            expect(broker.signal.aborted).toBe(false);
        });

        test("after the client left it changes nothing: the disconnect's reason stands, and the request is released once", async () =>
        {
            const { broker, releaseCallCount } = releaseCountedBroker();
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("streaming");
                await producerGate.promise;
            }, broker);

            const reader = engine.readable.getReader();
            await reader.read();
            await reader.cancel("client walked away");

            engine.endForSessionEnd();

            expect(releaseCallCount()).toBe(1);
            expect(broker.signal.reason).not.toBe(RequestAbortBroker.sessionEndedReason);

            producerGate.resolve();
        });

        test("after the producer failed it changes nothing: one release, and the signal never fires", async () =>
        {
            const { restore } = installCapturingLogger();

            try
            {
                const { broker, releaseCallCount } = releaseCountedBroker();
                const producerFailure = new Error("producer exploded mid-stream");

                const engine = StreamedResponseBody.forCallback(async () =>
                {
                    throw producerFailure;
                }, broker);

                expect(await engine.readable.getReader().read().then(() => null, (readError: unknown) => readError)).toBe(producerFailure);

                engine.endForSessionEnd();

                expect(releaseCallCount()).toBe(1);
                expect(broker.signal.aborted).toBe(false);
            }
            finally
            {
                restore();
            }
        });
    });

    describe("endForSessionEnd — ended as its own request, whoever ends it", () =>
    {
        test("the request's scope settles as failed, with the reason session-ended", () =>
        {
            const settledOutcomes: ScopeOutcome[] = [];
            const engine = StreamedResponseBody.forEventStream(async () => undefined, RequestAbortBroker.standalone(), 0);

            engine.onRequestSettled((streamOutcome) =>
            {
                settledOutcomes.push(streamOutcome);
            });

            engine.endForSessionEnd();

            expect(settledOutcomes).toEqual([{ outcome: "failed", reason: "session-ended" }]);
        });

        test("ended from another request, its teardown runs in its own request's frame, with its own request's id and its own user's id, never the caller's", () =>
        {
            const streamFrame = requestFrame();
            const endingFrame = requestFrame();
            const teardownSaw: { frame: RequestScopeFrame | null; requestId: string | null; userId: string | number | null }[] = [];

            const engine = asRequest("stream-request", 7, streamFrame, () =>
            {
                return StreamedResponseBody.forEventStream(async () => undefined, RequestAbortBroker.standalone(), 0);
            });

            engine.onRequestSettled(() =>
            {
                teardownSaw.push({
                    frame: RequestScope.currentFrame(),
                    requestId: RequestLogFrame.currentRequestId(),
                    userId: RequestLogFrame.currentUserIds().userId,
                });
            });

            // The sign-out request that ends the stream: another frame,
            // another request id and another user.
            asRequest("sign-out-request", 9, endingFrame, () =>
            {
                engine.endForSessionEnd();
            });

            expect(teardownSaw).toHaveLength(1);
            expect(teardownSaw[0]?.frame).toBe(streamFrame);
            expect([teardownSaw[0]?.requestId, teardownSaw[0]?.userId]).toEqual(["stream-request", 7]);
        });

        test("ended from outside any request, as the recheck's timer ends it, its teardown still runs in its own request's frame", () =>
        {
            const streamFrame = requestFrame();
            const teardownFrames: (RequestScopeFrame | null)[] = [];

            const engine = asRequest("stream-request", 7, streamFrame, () =>
            {
                return StreamedResponseBody.forEventStream(async () => undefined, RequestAbortBroker.standalone(), 0);
            });

            engine.onRequestSettled(() =>
            {
                teardownFrames.push(RequestScope.currentFrame());
            });

            engine.endForSessionEnd();

            expect(teardownFrames).toEqual([streamFrame]);
        });
    });

    describe("request-scope inheritance", () =>
    {
        test("the producer runs inside the frame captured when the stream was armed — never the consumer's ambient scope", async () =>
        {
            // Read inside another frame. Bun 1.4.5 itself restores the
            // context a stream was built in around its source's pull(),
            // and the engine builds its stream as it is armed, so on this
            // runtime the producer finds the armed frame with or without
            // the engine's own re-entry. The next case shows that re-entry
            // on a runtime that calls pull() in the reader's context.
            const armFrame: RequestScopeFrame = {
                requestScopedInstanceStore: new RequestScopedInstanceStore(),
                channel: RequestScopeChannel.TEST,
                channelContext: {},
                parentFrame: null,
            };
            const consumeFrame: RequestScopeFrame = {
                requestScopedInstanceStore: new RequestScopedInstanceStore(),
                channel: RequestScopeChannel.TEST,
                channelContext: {},
                parentFrame: null,
            };

            const observedFrames: Array<RequestScopeFrame | null> = [];

            const engine = RequestScope.run(armFrame, () =>
            {
                return StreamedResponseBody.forCallback(async (stream) =>
                {
                    observedFrames.push(RequestScope.currentFrame());
                    await stream.write("payload");
                }, RequestAbortBroker.standalone());
            });

            await RequestScope.run(consumeFrame, async () =>
            {
                await drainToCompletion(engine.readable.getReader());
            });

            expect(observedFrames).toHaveLength(1);
            expect(observedFrames[0]).toBe(armFrame);
        });

        test("on a runtime that calls a stream's pull() in its reader's context, the producer still runs in the frame it was armed in, and logs as the request that armed it", async () =>
        {
            const armFrame = requestFrame();
            const readFrame = requestFrame();
            const producerSaw: { frame: RequestScopeFrame | null; requestId: string | null }[] = [];
            const runInReaderContext = asRequest("reading-request", 9, readFrame, () => AsyncLocalStorage.snapshot());

            const buildEngine = (): StreamedResponseBody => StreamedResponseBody.forCallback(async (stream) =>
            {
                producerSaw.push({ frame: RequestScope.currentFrame(), requestId: RequestLogFrame.currentRequestId() });
                await stream.write("payload");
            }, RequestAbortBroker.standalone());

            const engine = asRequest("streaming-request", 7, armFrame, () =>
            {
                return ReaderContextReadableStream.whileStandingIn(runInReaderContext, buildEngine);
            });

            await drainToCompletion(engine.readable.getReader());

            expect(engine.readable).toBeInstanceOf(ReaderContextReadableStream);
            expect(producerSaw).toHaveLength(1);
            expect(producerSaw[0]?.frame).toBe(armFrame);
            expect(producerSaw[0]?.requestId).toBe("streaming-request");
        });

        test("with no frame at arm time the producer starts as a plain call — no frame is invented for it", async () =>
        {
            const observedFrames: Array<RequestScopeFrame | null> = [];

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                observedFrames.push(RequestScope.currentFrame());
                await stream.write("payload");
            }, RequestAbortBroker.standalone());

            await drainToCompletion(engine.readable.getReader());

            expect(observedFrames).toEqual([null]);
        });
    });

    describe("onRequestSettled", () =>
    {
        test("fires exactly once at the stream's settlement, and immediately for a listener registered after it, each reporting the completed producer", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const settledOutcomes: ScopeOutcome[] = [];

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("payload");
            }, broker);

            engine.onRequestSettled((streamOutcome) =>
            {
                settledOutcomes.push(streamOutcome);
            });

            expect(settledOutcomes).toEqual([]);
            await drainToCompletion(engine.readable.getReader());
            expect(settledOutcomes).toEqual([{ outcome: "completed" }]);

            // A listener arriving after settlement runs at once — the seam
            // never strands late registrants, and they learn the same outcome.
            engine.onRequestSettled((streamOutcome) =>
            {
                settledOutcomes.push(streamOutcome);
            });
            expect(settledOutcomes).toEqual([{ outcome: "completed" }, { outcome: "completed" }]);
        });

        test("fires when the shutdown drain ends the stream, reporting the request as cut off by shutdown — the settlement path a deploy relies on for long-lived streams", () =>
        {
            const broker = RequestAbortBroker.standalone();
            const settledOutcomes: ScopeOutcome[] = [];

            // An armed-but-unread event stream: the producer never starts
            // (no pull), which is exactly the state the drain can find a
            // stream in — settlement must still be delivered.
            const engine = StreamedResponseBody.forEventStream(async (stream) =>
            {
                await stream.send("never delivered");
            }, broker, 0);

            engine.onRequestSettled((streamOutcome) =>
            {
                settledOutcomes.push(streamOutcome);
            });

            expect(settledOutcomes).toEqual([]);
            engine.endForServerShutdown();
            expect(settledOutcomes).toEqual([{ outcome: "failed", reason: "shutdown" }]);
        });

        test("a framework discard does not fire it — the request lives on and the listener waits for the request's own end, which reports completed", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const settledOutcomes: ScopeOutcome[] = [];

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("never delivered");
            }, broker);

            engine.onRequestSettled((streamOutcome) =>
            {
                settledOutcomes.push(streamOutcome);
            });

            // The discard sentinel ends THIS stream but not the request —
            // the broker stays unreleased for the replacement body's own
            // terminal state, so the listener must not fire here.
            await engine.readable.cancel(StreamedResponseBody.bodyDiscardedReason);

            expect(engine.isEnded).toBe(true);
            expect(settledOutcomes).toEqual([]);

            // Whoever owns the replacement releases the request; only then
            // does the settlement listener run. The stream did not end the
            // request, so it has no failure of its own to report.
            broker.release();
            expect(settledOutcomes).toEqual([{ outcome: "completed" }]);
        });

        test("an explicit writer close settles the request completed", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const settledOutcomes: ScopeOutcome[] = [];

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("partial");
                stream.close();
            }, broker);

            engine.onRequestSettled((streamOutcome) =>
            {
                settledOutcomes.push(streamOutcome);
            });

            await drainToCompletion(engine.readable.getReader());

            expect(settledOutcomes).toEqual([{ outcome: "completed" }]);
        });

        test("a producer failure while the request is live settles it failed with producer-failed", async () =>
        {
            const { restore } = installCapturingLogger();

            try
            {
                const broker = RequestAbortBroker.standalone();
                const settledOutcomes: ScopeOutcome[] = [];

                const engine = StreamedResponseBody.forCallback(async () =>
                {
                    throw new Error("producer exploded");
                }, broker);

                engine.onRequestSettled((streamOutcome) =>
                {
                    settledOutcomes.push(streamOutcome);
                });

                await engine.readable.getReader().read().catch((readError: unknown) => readError);

                expect(settledOutcomes).toEqual([{ outcome: "failed", reason: "producer-failed" }]);
            }
            finally
            {
                restore();
            }
        });

        test.each([
            ["the client leaving", (broker: RequestAbortBroker) => broker.abortForClientDisconnect(), "disconnected"],
            ["the shutdown drain", (broker: RequestAbortBroker) => broker.abortForServerShutdown(), "shutdown"],
        ] as const)("a producer failing because %s fired the signal reports the abort that caused it, not a failure of its own", async (_, abortRequest, expectedReason) =>
        {
            const { restore } = installCapturingLogger();

            try
            {
                const broker = RequestAbortBroker.standalone();
                const settledOutcomes: ScopeOutcome[] = [];
                const upstreamGate = deferred();

                const engine = StreamedResponseBody.forCallback(async () =>
                {
                    await upstreamGate.promise;

                    // An upstream call aborted with the request's signal rejects with its reason.
                    throw broker.signal.reason;
                }, broker);

                engine.onRequestSettled((streamOutcome) =>
                {
                    settledOutcomes.push(streamOutcome);
                });

                const pendingRead = engine.readable.getReader().read().catch((readError: unknown) => readError);
                abortRequest(broker);
                upstreamGate.resolve();
                await pendingRead;

                expect(settledOutcomes).toEqual([{ outcome: "failed", reason: expectedReason }]);
            }
            finally
            {
                restore();
            }
        });

        test("a consumer cancellation, the client going away, settles it disconnected", async () =>
        {
            const broker = RequestAbortBroker.standalone();
            const settledOutcomes: ScopeOutcome[] = [];
            const producerGate = deferred();

            const engine = StreamedResponseBody.forCallback(async (stream) =>
            {
                await stream.write("first");
                await producerGate.promise;
            }, broker);

            engine.onRequestSettled((streamOutcome) =>
            {
                settledOutcomes.push(streamOutcome);
            });

            const reader = engine.readable.getReader();
            await reader.read();
            await reader.cancel(new Error("browser tab closed"));
            producerGate.resolve();

            expect(settledOutcomes).toEqual([{ outcome: "failed", reason: "disconnected" }]);
        });

        test("a heartbeat whose write fails, as a dead socket's does, settles it disconnected", async () =>
        {
            const { restore } = installCapturingLogger();

            try
            {
                const broker = RequestAbortBroker.standalone();
                const settledOutcomes: ScopeOutcome[] = [];
                const producerGate = deferred();

                const engine = StreamedResponseBody.forEventStream(async (stream) =>
                {
                    await stream.send("tick");
                    await producerGate.promise;
                }, broker, 0);

                engine.onRequestSettled((streamOutcome) =>
                {
                    settledOutcomes.push(streamOutcome);
                });

                const reader = engine.readable.getReader();
                await reader.read();

                // A controller whose enqueue throws stands in for a dead
                // socket's, the one state no in-process stream can reach.
                const deadSocketController = {
                    enqueue: function(): never
                    {
                        throw new TypeError("the socket is closed");
                    },
                    error: function(): void {},
                    close: function(): void {},
                };
                (engine as unknown as { controller: unknown }).controller = deadSocketController;

                engine.writeHeartbeatFrame();

                expect(settledOutcomes).toEqual([{ outcome: "failed", reason: "disconnected" }]);
                expect(broker.signal.aborted).toBe(true);

                producerGate.resolve();
            }
            finally
            {
                restore();
            }
        });
    });
});
