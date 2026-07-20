import { describe, expect, test } from "bun:test";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { StreamWriter } from "@voltis/modules/Http/Streaming/StreamWriter";
import { HttpStreamingError } from "@voltis/modules/Http/Streaming/Errors/HttpStreamingError";
import { StreamClosedError } from "@voltis/modules/Http/Streaming/Errors/StreamClosedError";
import { EventStreamClosedError } from "@voltis/modules/Http/Streaming/Errors/EventStreamClosedError";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// The stream engine logs through log() on producer-failure paths; bootstrap
// a default logger so an unexpected callback failure surfaces as a test
// failure rather than a missing-logger crash.
ensureTestLoggerBootstrapped();

const utf8Decoder = new TextDecoder();

/**
 * The response body as consumed over the wire — the writers are driven
 * exclusively through the real public surface (`response.stream()` +
 * `response.toBunResponse().body`), never by constructing engine internals.
 */
function streamedBody(response: HttpResponse): ReadableStream<Uint8Array>
{
    const body = response.toBunResponse().body;

    if (body === null)
    {
        throw new Error("Expected the streamed response to expose a readable body.");
    }

    return body;
}

/** Drain the body to completion, returning every delivered chunk in order. */
// Capped drain: a stream that never ends fails the test loudly instead of
// stalling the runner to the per-test timeout (the engine suite's pattern).
async function readAllChunks(body: ReadableStream<Uint8Array>, maximumReads: number = 64): Promise<Uint8Array[]>
{
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];

    for (let readCount = 0; readCount < maximumReads; readCount++)
    {
        const { done, value } = await reader.read();

        if (done === true)
        {
            reader.releaseLock();
            return chunks;
        }

        if (value !== undefined)
        {
            chunks.push(value);
        }
    }

    throw new Error(`The stream did not complete within ${maximumReads} reads.`);
}

function concatenateChunks(chunks: readonly Uint8Array[]): Uint8Array
{
    const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const joined = new Uint8Array(totalBytes);
    let offset = 0;

    for (const chunk of chunks)
    {
        joined.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return joined;
}

async function readBodyBytes(body: ReadableStream<Uint8Array>): Promise<Uint8Array>
{
    return concatenateChunks(await readAllChunks(body));
}

async function readBodyText(body: ReadableStream<Uint8Array>): Promise<string>
{
    return utf8Decoder.decode(await readBodyBytes(body));
}

function onceAborted(signal: AbortSignal): Promise<void>
{
    // The abort may already have fired while the producer was parked in a
    // backpressure-gated write — the "abort" event never re-fires, so an
    // already-aborted signal must resolve immediately.
    if (signal.aborted === true)
    {
        return Promise.resolve();
    }

    return new Promise<void>((resolve) =>
    {
        signal.addEventListener("abort", () => resolve(), { once: true });
    });
}

type ConsumerCancelObservations = {
    closedBeforeCancel: boolean | null;
    signalAbortedBeforeCancel: boolean | null;
    closedAfterCancel: boolean | null;
    signalAbortedAfterCancel: boolean | null;
    abortReason: unknown;
    writeAfterCancelError: unknown;
};

/**
 * Shared fixture for the consumer-disconnect cases: the producer writes one
 * chunk, parks on the writer's abort signal, and — once the consumer cancels
 * the response body reader — records what the writer surface looks like from
 * inside the callback, including the error a post-cancel write() raises.
 */
async function driveConsumerCancelledStream(): Promise<ConsumerCancelObservations>
{
    const observations: ConsumerCancelObservations = {
        closedBeforeCancel: null,
        signalAbortedBeforeCancel: null,
        closedAfterCancel: null,
        signalAbortedAfterCancel: null,
        abortReason: null,
        writeAfterCancelError: null,
    };

    let resolveProducerFinished: () => void = () => {};
    const producerFinished = new Promise<void>((resolve) =>
    {
        resolveProducerFinished = resolve;
    });

    const response = new HttpResponse();

    response.stream(async (stream) =>
    {
        observations.closedBeforeCancel = stream.closed;
        observations.signalAbortedBeforeCancel = stream.signal.aborted;

        await stream.write("first");
        await onceAborted(stream.signal);

        observations.closedAfterCancel = stream.closed;
        observations.signalAbortedAfterCancel = stream.signal.aborted;
        observations.abortReason = stream.signal.reason;

        try
        {
            await stream.write("after-cancel");
        }
        catch (error)
        {
            observations.writeAfterCancelError = error;
        }

        resolveProducerFinished();
    });

    const reader = streamedBody(response).getReader();
    const firstRead = await reader.read();
    expect(firstRead.done).toBe(false);
    expect(utf8Decoder.decode(firstRead.value)).toBe("first");

    await reader.cancel();
    await producerFinished;

    return observations;
}

describe("StreamWriter (driven through response.stream())", () => {
    describe("the producer callback", () => {
        test("receives a framework-constructed StreamWriter", async () => {
            let receivedWriter: unknown = null;
            const response = new HttpResponse();

            response.stream((stream) =>
            {
                receivedWriter = stream;
            });

            await readAllChunks(streamedBody(response));

            expect(receivedWriter).toBeInstanceOf(StreamWriter);
        });
    });

    describe("chunk delivery", () => {
        // The single delivery smoke at this tier: ordering through the
        // public writer surface. Byte-encoding, Uint8Array pass-through,
        // and empty-chunk semantics are owned by the engine suite
        // (StreamedResponseBody.test.ts).
        test("chunks arrive at the consumer in producer write order", async () => {
            const response = new HttpResponse();

            response.stream(async (stream) =>
            {
                await stream.write("alpha-");
                await stream.write("beta-");
                await stream.write("gamma");
            });

            expect(await readBodyText(streamedBody(response))).toBe("alpha-beta-gamma");
        });
    });

    describe("backpressure-gated writing", () => {
        test("write() resolves under a plain consumer read loop, delivering every chunk in order", async () => {
            const chunkCount = 25;
            let producerCompleted = false;
            const response = new HttpResponse();

            response.stream(async (stream) =>
            {
                for (let index = 0; index < chunkCount; index += 1)
                {
                    await stream.write(`chunk-${index};`);
                }

                producerCompleted = true;
            });

            const bodyText = await readBodyText(streamedBody(response));
            const expectedText = Array.from({ length: chunkCount }, (_, index) => `chunk-${index};`).join("");

            expect(bodyText).toBe(expectedText);
            expect(producerCompleted).toBe(true);
        });
    });

    describe("close()", () => {
        test("close() mid-callback ends the stream cleanly — the consumer sees done with no trailing chunks", async () => {
            let callbackRanToCompletion = false;
            const response = new HttpResponse();

            response.stream(async (stream) =>
            {
                await stream.write("first");
                stream.close();
                callbackRanToCompletion = true;
            });

            const chunks = await readAllChunks(streamedBody(response));

            expect(chunks).toHaveLength(1);
            expect(utf8Decoder.decode(chunks[0])).toBe("first");
            expect(callbackRanToCompletion).toBe(true);
        });

        test("close() is idempotent — a second close() is a no-op that does not throw", async () => {
            const observed: { secondCloseError: unknown; closedAfterBothCloses: boolean | null } = {
                secondCloseError: null,
                closedAfterBothCloses: null,
            };
            const response = new HttpResponse();

            response.stream(async (stream) =>
            {
                await stream.write("only");
                stream.close();

                try
                {
                    stream.close();
                }
                catch (error)
                {
                    observed.secondCloseError = error;
                }

                observed.closedAfterBothCloses = stream.closed;
            });

            expect(await readBodyText(streamedBody(response))).toBe("only");
            expect(observed.secondCloseError).toBeNull();
            expect(observed.closedAfterBothCloses).toBe(true);
        });

        test("a deliberate close() does not abort the request signal — completion is not a client disconnect", async () => {
            const observed: { signalAbortedAfterClose: boolean | null } = { signalAbortedAfterClose: null };
            const response = new HttpResponse();

            response.stream(async (stream) =>
            {
                await stream.write("done");
                stream.close();
                observed.signalAbortedAfterClose = stream.signal.aborted;
            });

            expect(await readBodyText(streamedBody(response))).toBe("done");
            expect(observed.signalAbortedAfterClose).toBe(false);
        });
    });

    describe("write() after the stream has ended", () => {
        test("write() after close() throws StreamClosedError — the raw-stream member of the streaming error family", async () => {
            let writeAfterCloseError: unknown = null;
            const response = new HttpResponse();

            response.stream(async (stream) =>
            {
                stream.close();

                try
                {
                    await stream.write("too-late");
                }
                catch (error)
                {
                    writeAfterCloseError = error;
                }
            });

            await readAllChunks(streamedBody(response));

            expect(writeAfterCloseError).toBeInstanceOf(StreamClosedError);
            expect(writeAfterCloseError).toBeInstanceOf(HttpStreamingError);
            // The raw-stream error, not its SSE sibling — the two classes
            // must stay distinguishable for typed catch blocks.
            expect(writeAfterCloseError).not.toBeInstanceOf(EventStreamClosedError);

            if (!(writeAfterCloseError instanceof StreamClosedError))
            {
                throw new Error("unreachable");
            }

            expect(writeAfterCloseError.name).toBe("StreamClosedError");
            expect(StreamClosedError.displayName).toBe("StreamClosedError");
            expect(writeAfterCloseError.code).toBe("http-stream-closed");
            expect(writeAfterCloseError.message).toContain("Cannot write to this response stream");
        });

        test("write() after the consumer cancelled the body reader throws the same StreamClosedError as an explicit close", async () => {
            const observations = await driveConsumerCancelledStream();

            expect(observations.writeAfterCancelError).toBeInstanceOf(StreamClosedError);
            expect(observations.writeAfterCancelError).toBeInstanceOf(HttpStreamingError);

            if (!(observations.writeAfterCancelError instanceof StreamClosedError))
            {
                throw new Error("unreachable");
            }

            expect(observations.writeAfterCancelError.code).toBe("http-stream-closed");
            expect(observations.writeAfterCancelError.message).toContain("Cannot write to this response stream");
        });
    });

    describe("the closed getter", () => {
        test("closed is false while the stream is live and flips true after close()", async () => {
            const observed: { closedWhileStreaming: boolean | null; closedAfterClose: boolean | null } = {
                closedWhileStreaming: null,
                closedAfterClose: null,
            };
            const response = new HttpResponse();

            response.stream(async (stream) =>
            {
                observed.closedWhileStreaming = stream.closed;
                await stream.write("body");
                stream.close();
                observed.closedAfterClose = stream.closed;
            });

            await readAllChunks(streamedBody(response));

            expect(observed.closedWhileStreaming).toBe(false);
            expect(observed.closedAfterClose).toBe(true);
        });

        test("closed flips true after the consumer cancels the response body reader", async () => {
            const observations = await driveConsumerCancelledStream();

            expect(observations.closedBeforeCancel).toBe(false);
            expect(observations.closedAfterCancel).toBe(true);
        });
    });

    describe("the signal getter", () => {
        test("signal exposes a stable AbortSignal instance that starts unaborted", async () => {
            const observed: {
                signalIsAbortSignal: boolean | null;
                signalIdentityStable: boolean | null;
                abortedWhileStreaming: boolean | null;
            } = {
                signalIsAbortSignal: null,
                signalIdentityStable: null,
                abortedWhileStreaming: null,
            };
            const response = new HttpResponse();

            response.stream(async (stream) =>
            {
                observed.signalIsAbortSignal = stream.signal instanceof AbortSignal;
                observed.signalIdentityStable = stream.signal === stream.signal;
                observed.abortedWhileStreaming = stream.signal.aborted;
                await stream.write("payload");
            });

            await readAllChunks(streamedBody(response));

            expect(observed.signalIsAbortSignal).toBe(true);
            expect(observed.signalIdentityStable).toBe(true);
            expect(observed.abortedWhileStreaming).toBe(false);
        });

        test("signal aborts when the consumer cancels the response body reader", async () => {
            const observations = await driveConsumerCancelledStream();

            expect(observations.signalAbortedBeforeCancel).toBe(false);
            expect(observations.signalAbortedAfterCancel).toBe(true);
            // Standard abort semantics as userland observes them; the
            // reason's message wording belongs to the broker's own suite.
            expect(observations.abortReason).toBeInstanceOf(DOMException);

            if (!(observations.abortReason instanceof DOMException))
            {
                throw new Error("unreachable");
            }

            expect(observations.abortReason.name).toBe("AbortError");
        });
    });
});
