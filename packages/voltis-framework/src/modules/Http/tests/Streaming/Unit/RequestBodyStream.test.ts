import { describe, expect, test } from "bun:test";
import { RequestBodyStream } from "#voltis/modules/Http/Streaming/RequestBodyStream";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { PayloadTooLargeException } from "#voltis/modules/Http/Exceptions/PayloadTooLargeException";
import {
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
    flushTestLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { log } from "#voltis/modules/Logging/Helpers/log";

// The discard path logs at debug level, so a default logger must exist —
// the same bootstrap createTestHttpKernel performs for the kernel's error
// path. Production reaches the logger via Application's constructor.
ensureTestLoggerBootstrapped();

/**
 * The guarded inbound reader in isolation: laziness, chunk relay, the
 * per-route size cap, disconnect/failure normalisation, and consumer
 * cancellation — all against hand-built sources and standalone brokers.
 *
 * Ownership boundaries: the one-shot consumption-mode guards live with
 * `HttpRequestBody` (its own unit suite), the `request.bodyStream()`
 * delegation with `HttpRequest`'s, and kernel-assembled flows (negotiated
 * 413, quiet-abort suppression) in the Streaming Integration tier.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type SourceProbe = {
    pullCount: number;
    cancelCount: number;
    cancelReason: unknown;
};

function createSourceProbe(): SourceProbe
{
    return { pullCount: 0, cancelCount: 0, cancelReason: undefined };
}

// A pull-per-read source ({ highWaterMark: 0 }, matching the native body's
// laziness) that delivers the given chunks in order, then closes. The probe
// records every pull and any cancellation with its reason.
function createChunkSource(chunks: readonly Uint8Array[]): { stream: ReadableStream<Uint8Array>; probe: SourceProbe }
{
    const probe = createSourceProbe();
    let index = 0;

    const stream = new ReadableStream<Uint8Array>(
        {
            pull: function(controller): void
            {
                probe.pullCount += 1;

                if (index >= chunks.length)
                {
                    controller.close();
                    return;
                }

                controller.enqueue(chunks[index] as Uint8Array);
                index += 1;
            },
            cancel: function(reason): void
            {
                probe.cancelCount += 1;
                probe.cancelReason = reason;
            },
        },
        { highWaterMark: 0 }
    );

    return { stream: stream, probe: probe };
}

// A source whose read never resolves — a connection that has gone silent.
function createStalledSource(): { stream: ReadableStream<Uint8Array>; probe: SourceProbe }
{
    const probe = createSourceProbe();

    const stream = new ReadableStream<Uint8Array>(
        {
            pull: function(): Promise<void>
            {
                probe.pullCount += 1;
                return new Promise<void>(function() { /* never settles */ });
            },
            cancel: function(reason): void
            {
                probe.cancelCount += 1;
                probe.cancelReason = reason;
            },
        },
        { highWaterMark: 0 }
    );

    return { stream: stream, probe: probe };
}

// A source that delivers the given chunks, then errors with the given
// failure — the shape of a connection that died mid-body.
function createErroringSource(
    chunks: readonly Uint8Array[],
    failure: Error
): { stream: ReadableStream<Uint8Array>; probe: SourceProbe }
{
    const probe = createSourceProbe();
    let index = 0;

    const stream = new ReadableStream<Uint8Array>(
        {
            pull: function(controller): void
            {
                probe.pullCount += 1;

                if (index >= chunks.length)
                {
                    controller.error(failure);
                    return;
                }

                controller.enqueue(chunks[index] as Uint8Array);
                index += 1;
            },
            cancel: function(reason): void
            {
                probe.cancelCount += 1;
                probe.cancelReason = reason;
            },
        },
        { highWaterMark: 0 }
    );

    return { stream: stream, probe: probe };
}

function textChunks(...parts: readonly string[]): Uint8Array[]
{
    return parts.map(function(part) { return encoder.encode(part); });
}

function joinChunks(chunks: readonly Uint8Array[]): string
{
    return chunks.map(function(chunk) { return decoder.decode(chunk); }).join("");
}

// Capped drain: a stream that never ends fails the test loudly instead of
// stalling the runner to the per-test timeout (the engine suite's pattern).
async function collectChunks(bodyStream: RequestBodyStream, maximumReads: number = 64): Promise<Uint8Array[]>
{
    const received: Uint8Array[] = [];

    for await (const chunk of bodyStream)
    {
        received.push(chunk);

        if (received.length > maximumReads)
        {
            throw new Error(`The stream did not complete within ${maximumReads} reads.`);
        }
    }

    return received;
}

// Await the action and hand back its rejection — failing loudly when the
// action unexpectedly completes, so no "expected to throw" case can pass
// by accident.
async function captureRejection(action: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await action();
    }
    catch (error)
    {
        return error;
    }

    throw new Error("Expected the action to reject, but it completed.");
}

describe("RequestBodyStream", () =>
{
    describe("construction and laziness", () =>
    {
        test("construction and openStream alone pull nothing from the source — the first consumer read triggers exactly one pull", async () =>
        {
            const { stream, probe } = createChunkSource(textChunks("payload"));
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            await Bun.sleep(10);
            expect(probe.pullCount).toBe(0);

            const firstRead = await bodyStream.readable.getReader().read();

            expect(firstRead.done).toBe(false);
            expect(probe.pullCount).toBe(1);
        });

        test("a null source (bodiless request) yields an empty, already-complete stream with zero bytes read", async () =>
        {
            const bodyStream = new RequestBodyStream(null, null, RequestAbortBroker.standalone());

            const received = await collectChunks(bodyStream);

            expect(received).toHaveLength(0);
            expect(bodyStream.bytesRead).toBe(0);
        });

        test("a source that closes immediately completes cleanly with zero chunks and zero bytes read", async () =>
        {
            const { stream } = createChunkSource([]);
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            const received = await collectChunks(bodyStream);

            expect(received).toHaveLength(0);
            expect(bodyStream.bytesRead).toBe(0);
        });
    });

    describe("consumption and chunk integrity", () =>
    {
        test("chunks arrive in order with their boundaries preserved, and bytesRead totals the observed bytes", async () =>
        {
            const { stream } = createChunkSource(textChunks("alpha-", "beta-", "gamma"));
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            const received = await collectChunks(bodyStream);

            expect(received).toHaveLength(3);
            expect(joinChunks(received)).toBe("alpha-beta-gamma");
            expect(bodyStream.bytesRead).toBe(16);
        });

        test("binary chunks round-trip byte-for-byte — every value 0x00-0xFF survives the relay untouched", async () =>
        {
            const allByteValues = new Uint8Array(256);

            for (let value = 0; value < 256; value += 1)
            {
                allByteValues[value] = value;
            }

            const { stream } = createChunkSource([allByteValues]);
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            const received = await collectChunks(bodyStream);

            expect(received).toHaveLength(1);
            expect(received[0]).toEqual(allByteValues);
            expect(bodyStream.bytesRead).toBe(256);
        });

        test("zero-length chunks are relayed transparently and add nothing to bytesRead", async () =>
        {
            const { stream } = createChunkSource([new Uint8Array(0), encoder.encode("data")]);
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            const received = await collectChunks(bodyStream);

            expect(received).toHaveLength(2);
            expect(received[0]?.byteLength).toBe(0);
            expect(bodyStream.bytesRead).toBe(4);
        });

        test("iterating again after clean completion yields nothing — the guarded stream is finished, not reset", async () =>
        {
            const { stream } = createChunkSource(textChunks("once"));
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            const firstPass = await collectChunks(bodyStream);
            const secondPass = await collectChunks(bodyStream);

            expect(firstPass).toHaveLength(1);
            expect(secondPass).toHaveLength(0);
            expect(bodyStream.bytesRead).toBe(4);
        });

        test("readable supports WHATWG piping — a pipeThrough transform sees the relayed bytes", async () =>
        {
            const { stream } = createChunkSource(textChunks("pipe-", "through"));
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            const upperCased = bodyStream.readable.pipeThrough(new TransformStream<Uint8Array, string>({
                transform: function(chunk, controller): void
                {
                    controller.enqueue(decoder.decode(chunk).toUpperCase());
                },
            }));

            const received: string[] = [];
            const reader = upperCased.getReader();

            // Capped drain: a stream that never ends fails the test loudly
            // instead of stalling the runner (the engine suite's pattern).
            for (let readCount = 0; readCount < 64; readCount += 1)
            {
                const { done, value } = await reader.read();

                if (done === true)
                {
                    expect(received.join("")).toBe("PIPE-THROUGH");
                    return;
                }

                if (value !== undefined)
                {
                    received.push(value);
                }
            }

            throw new Error("The piped stream did not complete within 64 reads.");
        });

        test("consuming through the iterator after readable has been locked throws the standard WHATWG lock TypeError", async () =>
        {
            const { stream } = createChunkSource(textChunks("locked"));
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            bodyStream.readable.getReader();

            const lockFailure = await captureRejection(async function()
            {
                for await (const _ of bodyStream) { /* never reached */ }
            });

            expect(lockFailure).toBeInstanceOf(TypeError);
            expect((lockFailure as TypeError).message.toLowerCase()).toContain("locked");
        });
    });

    describe("the per-route size cap", () =>
    {
        test("a body landing exactly on the cap passes untouched — the breach comparison is strictly greater-than", async () =>
        {
            const { stream, probe } = createChunkSource(textChunks("12345", "67890"));
            const bodyStream = new RequestBodyStream(stream, 10, RequestAbortBroker.standalone());

            const received = await collectChunks(bodyStream);

            expect(joinChunks(received)).toBe("1234567890");
            expect(bodyStream.bytesRead).toBe(10);
            expect(probe.cancelCount).toBe(0);
        });

        test("the chunk that pushes the tally over the cap throws PayloadTooLargeException, is never delivered, and cancels the source with the failure as reason", async () =>
        {
            const { stream, probe } = createChunkSource(textChunks("12345", "6789AB"));
            const broker = RequestAbortBroker.standalone();
            const bodyStream = new RequestBodyStream(stream, 10, broker);
            const delivered: Uint8Array[] = [];

            const failure = await captureRejection(async function()
            {
                for await (const chunk of bodyStream)
                {
                    delivered.push(chunk);
                }
            });

            expect(failure).toBeInstanceOf(PayloadTooLargeException);
            expect((failure as PayloadTooLargeException).message).toContain("The streamed request body exceeded the 10-byte limit");
            expect((failure as PayloadTooLargeException).message).toContain("after 11 bytes");
            expect(joinChunks(delivered)).toBe("12345");
            expect(bodyStream.bytesRead).toBe(11);
            expect(probe.cancelCount).toBe(1);
            expect(probe.cancelReason).toBeInstanceOf(PayloadTooLargeException);
        });

        test("a single first chunk larger than the cap is rejected immediately with nothing delivered", async () =>
        {
            const { stream } = createChunkSource([encoder.encode("x".repeat(64))]);
            const bodyStream = new RequestBodyStream(stream, 16, RequestAbortBroker.standalone());
            const delivered: Uint8Array[] = [];

            const failure = await captureRejection(async function()
            {
                for await (const chunk of bodyStream)
                {
                    delivered.push(chunk);
                }
            });

            expect(failure).toBeInstanceOf(PayloadTooLargeException);
            expect(delivered).toHaveLength(0);
            expect(bodyStream.bytesRead).toBe(64);
        });

        test("single-byte chunks straddling the cap deliver exactly the cap's worth before the next byte rejects — the tally is per chunk, not per read batch", async () =>
        {
            const singleBytes = [1, 2, 3, 4, 5].map(function(value) { return new Uint8Array([value]); });
            const { stream } = createChunkSource(singleBytes);
            const bodyStream = new RequestBodyStream(stream, 3, RequestAbortBroker.standalone());
            const delivered: Uint8Array[] = [];

            const failure = await captureRejection(async function()
            {
                for await (const chunk of bodyStream)
                {
                    delivered.push(chunk);
                }
            });

            expect(failure).toBeInstanceOf(PayloadTooLargeException);
            expect((failure as PayloadTooLargeException).message).toContain("exceeded the 3-byte limit");
            expect((failure as PayloadTooLargeException).message).toContain("after 4 bytes");
            expect(delivered).toHaveLength(3);
            expect(bodyStream.bytesRead).toBe(4);
        });

        test("an uncapped stream (no armed limit) relays without any size enforcement", async () =>
        {
            const { stream } = createChunkSource(textChunks("a".repeat(100), "b".repeat(100)));
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            const received = await collectChunks(bodyStream);

            expect(bodyStream.bytesRead).toBe(200);
            expect(received).toHaveLength(2);
        });

        test("a cap breach does not abort the broker — an oversized body is a client error, not a disconnect", async () =>
        {
            const { stream } = createChunkSource(textChunks("too-much-data"));
            const broker = RequestAbortBroker.standalone();
            const bodyStream = new RequestBodyStream(stream, 4, broker);

            await captureRejection(async function()
            {
                for await (const _ of bodyStream) { /* consume */ }
            });

            expect(broker.isAborted).toBe(false);
        });

        test("a zero-byte cap rejects the first non-empty chunk — a route demanding an empty body admits no bytes", async () =>
        {
            // 0 is a real armed limit (a route insisting on a bodiless
            // request), distinct from null (uncapped): the guard is active,
            // and the first byte trips it.
            const { stream, probe } = createChunkSource(textChunks("x"));
            const bodyStream = new RequestBodyStream(stream, 0, RequestAbortBroker.standalone());
            const delivered: Uint8Array[] = [];

            const failure = await captureRejection(async function()
            {
                for await (const chunk of bodyStream)
                {
                    delivered.push(chunk);
                }
            });

            expect(failure).toBeInstanceOf(PayloadTooLargeException);
            expect((failure as PayloadTooLargeException).message).toContain("exceeded the 0-byte limit");
            expect((failure as PayloadTooLargeException).message).toContain("after 1 bytes");
            expect(delivered).toHaveLength(0);
            expect(bodyStream.bytesRead).toBe(1);
            expect(probe.cancelCount).toBe(1);
        });

        test("a zero-byte cap still admits a genuinely empty body — the breach stays strictly greater-than at the zero boundary", async () =>
        {
            const { stream, probe } = createChunkSource([]);
            const bodyStream = new RequestBodyStream(stream, 0, RequestAbortBroker.standalone());

            const received = await collectChunks(bodyStream);

            expect(received).toHaveLength(0);
            expect(bodyStream.bytesRead).toBe(0);
            expect(probe.cancelCount).toBe(0);
        });
    });

    describe("disconnect and failure normalisation", () =>
    {
        test("a source failure mid-stream aborts the broker and rejects with the canonical client-disconnect reason — the identical signal.reason instance", async () =>
        {
            const { stream } = createErroringSource(textChunks("first"), new Error("socket vanished"));
            const broker = RequestAbortBroker.standalone();
            const bodyStream = new RequestBodyStream(stream, null, broker);

            const failure = await captureRejection(async function()
            {
                for await (const _ of bodyStream) { /* consume */ }
            });

            expect(broker.isAborted).toBe(true);
            expect(failure).toBe(broker.signal.reason);
            expect(failure).toBeInstanceOf(DOMException);
            expect((failure as DOMException).name).toBe("AbortError");
            // Pin WHICH abort reason fired: the client-disconnect one, not
            // the heartbeat-failure one.
            expect((failure as DOMException).message).toContain("client disconnected");
            expect((failure as DOMException).message).not.toContain("heartbeat");
        });

        test("bytesRead reflects the bytes observed before a disconnect — the monotonic tally survives the source failure", async () =>
        {
            // Two whole chunks (5 + 6 = 11 bytes) are consumed before the
            // third read errors. The failing read delivers no chunk, so the
            // tally must freeze at exactly the bytes seen before the
            // connection died — not reset, and not advanced by the failure.
            const { stream } = createErroringSource(textChunks("first", "second"), new Error("socket vanished"));
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

            await captureRejection(async function()
            {
                for await (const _ of bodyStream) { /* consume until the failure */ }
            });

            expect(bodyStream.bytesRead).toBe(11);
        });

        test("a broker aborted before the first read rejects immediately with its reason and never starts a native read", async () =>
        {
            const { stream, probe } = createStalledSource();
            const broker = RequestAbortBroker.standalone();
            broker.abortForClientDisconnect();

            const bodyStream = new RequestBodyStream(stream, null, broker);

            const failure = await captureRejection(async function()
            {
                await bodyStream.readable.getReader().read();
            });

            expect(failure).toBe(broker.signal.reason);
            expect(probe.pullCount).toBe(0);
        });

        test("an abort firing while a read is pending on a silent source frees the read with the canonical reason — a dead connection can never hang the consumer", async () =>
        {
            const { stream, probe } = createStalledSource();
            const broker = RequestAbortBroker.standalone();
            const bodyStream = new RequestBodyStream(stream, null, broker);

            const pendingRead = bodyStream.readable.getReader().read();
            setTimeout(function() { broker.abortForClientDisconnect(); }, 20);

            const failure = await captureRejection(async function()
            {
                await pendingRead;
            });

            expect(failure).toBe(broker.signal.reason);
            expect(probe.cancelCount).toBe(1);
        });

        test("a caller-supplied abort reason is passed through verbatim — the first reason wins and is never rewrapped", async () =>
        {
            const { stream } = createStalledSource();
            const broker = RequestAbortBroker.standalone();
            const upstreamReason = new Error("server draining for shutdown");
            const bodyStream = new RequestBodyStream(stream, null, broker);

            const pendingRead = bodyStream.readable.getReader().read();
            setTimeout(function() { broker.abort(upstreamReason); }, 20);

            const failure = await captureRejection(async function()
            {
                await pendingRead;
            });

            expect(failure).toBe(upstreamReason);
        });

        test("a rejection carrying Bun's transport-ceiling message translates to PayloadTooLargeException with the original preserved on cause — and no broker abort", async () =>
        {
            const ceilingFailure = new Error("Request body exceeded maxRequestBodySize");
            const { stream } = createErroringSource([], ceilingFailure);
            const broker = RequestAbortBroker.standalone();
            const bodyStream = new RequestBodyStream(stream, null, broker);

            const failure = await captureRejection(async function()
            {
                for await (const _ of bodyStream) { /* consume */ }
            });

            expect(failure).toBeInstanceOf(PayloadTooLargeException);
            expect((failure as PayloadTooLargeException).message).toContain("transport ceiling");
            expect((failure as PayloadTooLargeException).cause).toBe(ceilingFailure);
            expect(broker.isAborted).toBe(false);
        });

        test("a body a real Bun server cuts off at its transport ceiling rejects the read with PayloadTooLargeException and leaves the broker unaborted, though Bun aborts the native signal first", async () =>
        {
            const cutOffRead = Promise.withResolvers<{ failure: unknown; nativeAborted: boolean; brokerAborted: boolean }>();

            const server = Bun.serve({
                hostname: "127.0.0.1",
                port: 0,
                maxRequestBodySize: 256 * 1024,
                fetch: async function(request): Promise<Response>
                {
                    const broker = RequestAbortBroker.fromNativeRequest(request);

                    try
                    {
                        const bodyStream = new RequestBodyStream(request.body, null, broker);

                        const failure = await captureRejection(async function()
                        {
                            for await (const _ of bodyStream) { /* consume until the cut-off */ }
                        });

                        cutOffRead.resolve({
                            failure: failure,
                            nativeAborted: request.signal.aborted,
                            brokerAborted: broker.isAborted,
                        });
                    }
                    catch (error)
                    {
                        // A read that was never cut off fails the test at once, not at its timeout.
                        cutOffRead.reject(error);
                    }
                    finally
                    {
                        broker.release();
                    }

                    return new Response(null, { status: 413 });
                },
            });

            try
            {
                const response = await fetch(server.url, {
                    method: "POST",
                    headers: { Connection: "close" },
                    // No Content-Length: a declared one is refused before the handler runs.
                    body: createChunkSource(Array.from({ length: 16 }, () => new Uint8Array(64 * 1024))).stream,
                });

                expect(response.status).toBe(413);

                const { failure, nativeAborted, brokerAborted } = await cutOffRead.promise;

                expect(failure).toBeInstanceOf(PayloadTooLargeException);
                expect((failure as PayloadTooLargeException).message).toContain("transport ceiling");
                expect(nativeAborted).toBe(true);
                expect(brokerAborted).toBe(false);
            }
            finally
            {
                await server.stop(true);
            }
        });

        test("a { done: false, value: undefined } chunk violates the byte-stream contract and fails loud as a TypeError, not as a disconnect", async () =>
        {
            const probe = createSourceProbe();
            const violatingSource = new ReadableStream<Uint8Array>(
                {
                    pull: function(controller): void
                    {
                        probe.pullCount += 1;
                        controller.enqueue(undefined as unknown as Uint8Array);
                    },
                    cancel: function(reason): void
                    {
                        probe.cancelCount += 1;
                        probe.cancelReason = reason;
                    },
                },
                { highWaterMark: 0 }
            );
            const broker = RequestAbortBroker.standalone();
            const bodyStream = new RequestBodyStream(violatingSource, null, broker);

            const failure = await captureRejection(async function()
            {
                for await (const _ of bodyStream) { /* consume */ }
            });

            expect(failure).toBeInstanceOf(TypeError);
            expect((failure as TypeError).message).toContain("undefined chunk");
            expect(broker.isAborted).toBe(false);
            expect(probe.cancelCount).toBe(1);
            expect(probe.cancelReason).toBeInstanceOf(TypeError);
        });
    });

    describe("consumer cancellation", () =>
    {
        test("breaking out of a for-await cancels through to the source without aborting the broker — a consumer choosing to stop is not a disconnect", async () =>
        {
            const { stream, probe } = createChunkSource(textChunks("one", "two", "three"));
            const broker = RequestAbortBroker.standalone();
            const bodyStream = new RequestBodyStream(stream, null, broker);

            for await (const _ of bodyStream)
            {
                break;
            }

            // The break-cancel settles asynchronously; give it a tick.
            await Bun.sleep(10);

            expect(probe.cancelCount).toBe(1);
            expect(broker.isAborted).toBe(false);
        });

        test("an explicit readable.cancel(reason) propagates the reason to the source's cancel hook", async () =>
        {
            const { stream, probe } = createChunkSource(textChunks("unwanted"));
            const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());
            const cancelReason = new Error("consumer changed its mind");

            await bodyStream.readable.cancel(cancelReason);

            expect(probe.cancelCount).toBe(1);
            expect(probe.cancelReason).toBe(cancelReason);
        });

        test("cancelling while a read is pending on a silent source still reaches the source's cancel hook and never aborts the broker", async () =>
        {
            const { stream, probe } = createStalledSource();
            const broker = RequestAbortBroker.standalone();
            const bodyStream = new RequestBodyStream(stream, null, broker);

            const reader = bodyStream.readable.getReader();
            const pendingRead = reader.read();

            await reader.cancel("no longer needed");
            await pendingRead;

            expect(probe.cancelCount).toBe(1);
            expect(broker.isAborted).toBe(false);
        });
    });

    describe("discard diagnostics", () =>
    {
        test("a routine disconnect emits exactly one debug record for the discard rejection and never an error-level entry", async () =>
        {
            const { transport, restore } = installCapturingLogger();

            try
            {
                log().setLevel(LogLevel.DEBUG);

                const { stream } = createErroringSource(textChunks("first"), new Error("socket vanished"));
                const bodyStream = new RequestBodyStream(stream, null, RequestAbortBroker.standalone());

                await captureRejection(async function()
                {
                    for await (const _ of bodyStream) { /* consume */ }
                });
                await flushTestLogger();

                const discardRecords = transport.records().filter(function(record)
                {
                    return record.level === LogLevel.DEBUG
                        && record.message.includes("Discarding the native request body stream itself failed");
                });

                expect(discardRecords).toHaveLength(1);
                expect(String(discardRecords[0]?.context["error"])).toContain("socket vanished");
                expect(transport.records().filter(function(record) { return record.level === LogLevel.ERROR; })).toHaveLength(0);
            }
            finally
            {
                restore();
            }
        });

        test("the discard record carries the request's method and URL when the broker was built from a native request", async () =>
        {
            const { transport, restore } = installCapturingLogger();

            try
            {
                log().setLevel(LogLevel.DEBUG);

                const broker = RequestAbortBroker.fromNativeRequest(
                    new Request("https://voltis.test/uploads", { method: "POST", body: "x" })
                );
                const { stream } = createErroringSource([], new Error("socket vanished"));
                const bodyStream = new RequestBodyStream(stream, null, broker);

                await captureRejection(async function()
                {
                    for await (const _ of bodyStream) { /* consume */ }
                });
                await flushTestLogger();

                const discardRecord = transport.records().find(function(record)
                {
                    return record.message.includes("Discarding the native request body stream itself failed");
                });

                expect(discardRecord?.context["method"]).toBe("POST");
                expect(String(discardRecord?.context["url"])).toContain("/uploads");
            }
            finally
            {
                restore();
            }
        });

        test("a healthy cancellation (cap breach on a live source) logs nothing — the discard succeeded", async () =>
        {
            const { transport, restore } = installCapturingLogger();

            try
            {
                log().setLevel(LogLevel.DEBUG);

                const { stream } = createChunkSource(textChunks("over-the-limit"));
                const bodyStream = new RequestBodyStream(stream, 4, RequestAbortBroker.standalone());

                await captureRejection(async function()
                {
                    for await (const _ of bodyStream) { /* consume */ }
                });
                await flushTestLogger();

                expect(transport.records()).toHaveLength(0);
            }
            finally
            {
                restore();
            }
        });
    });
});
