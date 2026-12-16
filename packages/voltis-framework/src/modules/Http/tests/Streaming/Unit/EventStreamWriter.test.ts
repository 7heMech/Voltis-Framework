import { describe, expect, test } from "bun:test";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { EventStreamWriter } from "#voltis/modules/Http/Streaming/EventStreamWriter";
import { ServerSentEvent } from "#voltis/modules/Http/Streaming/ServerSentEvent";
import { HttpStreamingError } from "#voltis/modules/Http/Streaming/Errors/HttpStreamingError";
import { StreamClosedError } from "#voltis/modules/Http/Streaming/Errors/StreamClosedError";
import { EventStreamClosedError } from "#voltis/modules/Http/Streaming/Errors/EventStreamClosedError";
import { InvalidServerSentEventError } from "#voltis/modules/Http/Streaming/Errors/InvalidServerSentEventError";
import type { EventStreamCallback } from "#voltis/modules/Http/Streaming/StreamedResponseBody";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// The stream engine logs through log() on producer-failure paths; bootstrap
// a default logger so an unexpected callback failure surfaces as a test
// failure rather than a missing-logger crash.
ensureTestLoggerBootstrapped();

const utf8Decoder = new TextDecoder();

/**
 * Arm an event stream on a bare response with heartbeats disabled — the
 * heartbeat scheduler is owned by the engine's own suite, and a disabled
 * interval guarantees no timer can outlive a test here.
 */
function eventStreamResponse(callback: EventStreamCallback): HttpResponse
{
    const response = new HttpResponse();
    response.eventStream(callback, { heartbeatIntervalMs: 0 });
    return response;
}

/**
 * The response body as consumed over the wire — the writer is driven
 * exclusively through the real public surface (`response.eventStream()` +
 * `response.toBunResponse().body`), never by constructing engine internals.
 */
function streamedBody(response: HttpResponse): ReadableStream<Uint8Array>
{
    const body = response.toBunResponse().body;

    if (body === null)
    {
        throw new Error("Expected the event-stream response to expose a readable body.");
    }

    return body;
}

/** Drain the body to completion and decode the full wire text as UTF-8. */
// Capped drain: a stream that never ends fails the test loudly instead of
// stalling the runner to the per-test timeout (the engine suite's pattern).
async function readBodyText(body: ReadableStream<Uint8Array>, maximumReads: number = 64): Promise<string>
{
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let streamCompleted = false;

    for (let readCount = 0; readCount < maximumReads; readCount++)
    {
        const { done, value } = await reader.read();

        if (done === true)
        {
            streamCompleted = true;
            break;
        }

        if (value !== undefined)
        {
            chunks.push(value);
        }
    }

    if (streamCompleted === false)
    {
        throw new Error(`The stream did not complete within ${maximumReads} reads.`);
    }

    reader.releaseLock();

    const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const joined = new Uint8Array(totalBytes);
    let offset = 0;

    for (const chunk of chunks)
    {
        joined.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return utf8Decoder.decode(joined);
}

function onceAborted(signal: AbortSignal): Promise<void>
{
    // The abort may already have fired while the producer was parked in a
    // backpressure-gated send — the "abort" event never re-fires, so an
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
    sendAfterCancelError: unknown;
};

/**
 * Shared fixture for the consumer-disconnect cases: the producer sends one
 * event, parks on the writer's abort signal, and — once the consumer cancels
 * the response body reader — records what the writer surface looks like from
 * inside the callback, including the error a post-cancel send() raises.
 */
async function driveConsumerCancelledEventStream(): Promise<ConsumerCancelObservations>
{
    const observations: ConsumerCancelObservations = {
        closedBeforeCancel: null,
        signalAbortedBeforeCancel: null,
        closedAfterCancel: null,
        signalAbortedAfterCancel: null,
        abortReason: null,
        sendAfterCancelError: null,
    };

    let resolveProducerFinished: () => void = () => {};
    const producerFinished = new Promise<void>((resolve) =>
    {
        resolveProducerFinished = resolve;
    });

    const response = eventStreamResponse(async (stream) =>
    {
        observations.closedBeforeCancel = stream.closed;
        observations.signalAbortedBeforeCancel = stream.signal.aborted;

        await stream.send("first");
        await onceAborted(stream.signal);

        observations.closedAfterCancel = stream.closed;
        observations.signalAbortedAfterCancel = stream.signal.aborted;
        observations.abortReason = stream.signal.reason;

        try
        {
            await stream.send("after-cancel");
        }
        catch (error)
        {
            observations.sendAfterCancelError = error;
        }

        resolveProducerFinished();
    });

    const reader = streamedBody(response).getReader();
    const firstRead = await reader.read();
    expect(firstRead.done).toBe(false);
    expect(utf8Decoder.decode(firstRead.value)).toBe("data: first\n\n");

    await reader.cancel();
    await producerFinished;

    return observations;
}

describe("EventStreamWriter (driven through response.eventStream())", () => {
    describe("frame writing", () => {
        test("the producer callback receives a framework-constructed EventStreamWriter", async () => {
            let receivedWriter: unknown = null;

            const response = eventStreamResponse((stream) =>
            {
                receivedWriter = stream;
            });

            await readBodyText(streamedBody(response));

            expect(receivedWriter).toBeInstanceOf(EventStreamWriter);
        });

        test("send(data) with a string payload writes one complete, self-delimiting event frame", async () => {
            const response = eventStreamResponse(async (stream) =>
            {
                await stream.send("hello");
            });

            expect(await readBodyText(streamedBody(response))).toBe("data: hello\n\n");
        });

        test("send(data, options) serialises a non-string payload as JSON and carries the option fields", async () => {
            const response = eventStreamResponse(async (stream) =>
            {
                await stream.send({ price: 101.4 }, { event: "tick", id: "1", retry: 1000 });
            });

            expect(await readBodyText(streamedBody(response))).toBe(
                "event: tick\nid: 1\nretry: 1000\ndata: {\"price\":101.4}\n\n"
            );
        });

        test("send(ServerSentEvent.create(...)) writes the same frame as the equivalent data + options call", async () => {
            const response = eventStreamResponse(async (stream) =>
            {
                await stream.send(ServerSentEvent.create("ready", { event: "status" }));
                await stream.send("ready", { event: "status" });
            });

            const bodyText = await readBodyText(streamedBody(response));
            const expectedFrame = "event: status\ndata: ready\n\n";

            expect(bodyText).toBe(expectedFrame + expectedFrame);
        });

        test("comment(text) writes a comment frame", async () => {
            const response = eventStreamResponse(async (stream) =>
            {
                await stream.comment("checkpoint");
            });

            expect(await readBodyText(streamedBody(response))).toBe(": checkpoint\n\n");
        });

        test("successive sends and comments arrive on the wire in producer order", async () => {
            const response = eventStreamResponse(async (stream) =>
            {
                await stream.send("one");
                await stream.comment("mark");
                await stream.send("two");
            });

            expect(await readBodyText(streamedBody(response))).toBe(
                "data: one\n\n: mark\n\ndata: two\n\n"
            );
        });
    });

    describe("close()", () => {
        test("close() mid-callback ends the stream cleanly — the consumer sees done with no trailing frames", async () => {
            let callbackRanToCompletion = false;

            const response = eventStreamResponse(async (stream) =>
            {
                await stream.send("only");
                stream.close();
                callbackRanToCompletion = true;
            });

            expect(await readBodyText(streamedBody(response))).toBe("data: only\n\n");
            expect(callbackRanToCompletion).toBe(true);
        });

        test("close() is idempotent — a second close() is a no-op that does not throw", async () => {
            const observed: { secondCloseError: unknown; closedAfterBothCloses: boolean | null } = {
                secondCloseError: null,
                closedAfterBothCloses: null,
            };

            const response = eventStreamResponse(async (stream) =>
            {
                await stream.send("only");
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

            expect(await readBodyText(streamedBody(response))).toBe("data: only\n\n");
            expect(observed.secondCloseError).toBeNull();
            expect(observed.closedAfterBothCloses).toBe(true);
        });

        test("a deliberate close() does not abort the request signal — completion is not a client disconnect", async () => {
            const observed: { signalAbortedAfterClose: boolean | null } = { signalAbortedAfterClose: null };

            const response = eventStreamResponse(async (stream) =>
            {
                await stream.send("done");
                stream.close();
                observed.signalAbortedAfterClose = stream.signal.aborted;
            });

            await readBodyText(streamedBody(response));

            expect(observed.signalAbortedAfterClose).toBe(false);
        });
    });

    describe("sending after the stream has ended", () => {
        test("send() after close() throws EventStreamClosedError — the SSE member of the streaming error family", async () => {
            let sendAfterCloseError: unknown = null;

            const response = eventStreamResponse(async (stream) =>
            {
                stream.close();

                try
                {
                    await stream.send("too-late");
                }
                catch (error)
                {
                    sendAfterCloseError = error;
                }
            });

            await readBodyText(streamedBody(response));

            expect(sendAfterCloseError).toBeInstanceOf(EventStreamClosedError);
            expect(sendAfterCloseError).toBeInstanceOf(HttpStreamingError);
            // Three distinct classes must stay tellable apart: the SSE
            // closed error is neither the raw-stream closed error nor the
            // event-validation error.
            expect(sendAfterCloseError).not.toBeInstanceOf(StreamClosedError);
            expect(sendAfterCloseError).not.toBeInstanceOf(InvalidServerSentEventError);

            if (!(sendAfterCloseError instanceof EventStreamClosedError))
            {
                throw new Error("unreachable");
            }

            expect(sendAfterCloseError.name).toBe("EventStreamClosedError");
            expect(EventStreamClosedError.displayName).toBe("EventStreamClosedError");
            expect(sendAfterCloseError.code).toBe("http-event-stream-closed");
            expect(sendAfterCloseError.message).toContain("Cannot send on this event stream");
        });

        test("comment() after close() throws the same EventStreamClosedError as send()", async () => {
            let commentAfterCloseError: unknown = null;

            const response = eventStreamResponse(async (stream) =>
            {
                stream.close();

                try
                {
                    await stream.comment("too-late");
                }
                catch (error)
                {
                    commentAfterCloseError = error;
                }
            });

            await readBodyText(streamedBody(response));

            expect(commentAfterCloseError).toBeInstanceOf(EventStreamClosedError);
            expect(commentAfterCloseError).toBeInstanceOf(HttpStreamingError);
            expect(commentAfterCloseError).not.toBeInstanceOf(StreamClosedError);

            if (!(commentAfterCloseError instanceof EventStreamClosedError))
            {
                throw new Error("unreachable");
            }

            expect(commentAfterCloseError.code).toBe("http-event-stream-closed");
            expect(commentAfterCloseError.message).toContain("Cannot send on this event stream");
        });

        test("send() after the consumer cancelled the body reader throws the same EventStreamClosedError as an explicit close", async () => {
            const observations = await driveConsumerCancelledEventStream();

            expect(observations.sendAfterCancelError).toBeInstanceOf(EventStreamClosedError);
            expect(observations.sendAfterCancelError).toBeInstanceOf(HttpStreamingError);
            expect(observations.sendAfterCancelError).not.toBeInstanceOf(StreamClosedError);

            if (!(observations.sendAfterCancelError instanceof EventStreamClosedError))
            {
                throw new Error("unreachable");
            }

            expect(observations.sendAfterCancelError.code).toBe("http-event-stream-closed");
            expect(observations.sendAfterCancelError.message).toContain("Cannot send on this event stream");
        });
    });

    describe("invalid event options", () => {
        test("send() with invalid options throws InvalidServerSentEventError at the call site and does NOT close the stream", async () => {
            const observed: { invalidOptionsError: unknown; closedAfterInvalidSend: boolean | null } = {
                invalidOptionsError: null,
                closedAfterInvalidSend: null,
            };

            const response = eventStreamResponse(async (stream) =>
            {
                try
                {
                    await stream.send("payload", { retry: -1 });
                }
                catch (error)
                {
                    observed.invalidOptionsError = error;
                }

                observed.closedAfterInvalidSend = stream.closed;
                await stream.send("recovered");
                stream.close();
            });

            const bodyText = await readBodyText(streamedBody(response));

            expect(observed.invalidOptionsError).toBeInstanceOf(InvalidServerSentEventError);
            expect(observed.invalidOptionsError).toBeInstanceOf(HttpStreamingError);
            // Validation failed, not the stream lifecycle — pin the class
            // apart from the closed-stream error.
            expect(observed.invalidOptionsError).not.toBeInstanceOf(EventStreamClosedError);

            if (!(observed.invalidOptionsError instanceof InvalidServerSentEventError))
            {
                throw new Error("unreachable");
            }

            expect(observed.invalidOptionsError.code).toBe("http-invalid-server-sent-event");
            expect(observed.invalidOptionsError.message).toContain("'retry' field");
            expect(observed.invalidOptionsError.message).toContain("-1");

            // The stream stayed usable: nothing from the failed send hit the
            // wire and the follow-up frame delivered normally.
            expect(observed.closedAfterInvalidSend).toBe(false);
            expect(bodyText).toBe("data: recovered\n\n");
        });

        test("send() with a non-serialisable payload throws InvalidServerSentEventError at the call site and does NOT close the stream", async () => {
            // The mid-stream protection this guards: headers are committed
            // once the stream flows, so a payload JSON cannot represent
            // must fail at the send() call site, never corrupt the wire.
            const observed: { invalidPayloadError: unknown; closedAfterInvalidSend: boolean | null } = {
                invalidPayloadError: null,
                closedAfterInvalidSend: null,
            };

            const response = eventStreamResponse(async (stream) =>
            {
                try
                {
                    await stream.send(undefined);
                }
                catch (error)
                {
                    observed.invalidPayloadError = error;
                }

                observed.closedAfterInvalidSend = stream.closed;
                await stream.send("recovered");
                stream.close();
            });

            const bodyText = await readBodyText(streamedBody(response));

            expect(observed.invalidPayloadError).toBeInstanceOf(InvalidServerSentEventError);
            expect(observed.invalidPayloadError).not.toBeInstanceOf(EventStreamClosedError);

            if (!(observed.invalidPayloadError instanceof InvalidServerSentEventError))
            {
                throw new Error("unreachable");
            }

            expect(observed.invalidPayloadError.message).toContain("'data'");
            expect(observed.invalidPayloadError.message).toContain("undefined does not serialise to JSON");

            expect(observed.closedAfterInvalidSend).toBe(false);
            expect(bodyText).toBe("data: recovered\n\n");
        });
    });

    describe("the closed getter", () => {
        test("closed is false while the stream is live and flips true after close()", async () => {
            const observed: { closedWhileStreaming: boolean | null; closedAfterClose: boolean | null } = {
                closedWhileStreaming: null,
                closedAfterClose: null,
            };

            const response = eventStreamResponse(async (stream) =>
            {
                observed.closedWhileStreaming = stream.closed;
                await stream.send("body");
                stream.close();
                observed.closedAfterClose = stream.closed;
            });

            await readBodyText(streamedBody(response));

            expect(observed.closedWhileStreaming).toBe(false);
            expect(observed.closedAfterClose).toBe(true);
        });

        test("closed flips true after the consumer cancels the response body reader", async () => {
            const observations = await driveConsumerCancelledEventStream();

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

            const response = eventStreamResponse(async (stream) =>
            {
                observed.signalIsAbortSignal = stream.signal instanceof AbortSignal;
                observed.signalIdentityStable = stream.signal === stream.signal;
                observed.abortedWhileStreaming = stream.signal.aborted;
                await stream.send("payload");
            });

            await readBodyText(streamedBody(response));

            expect(observed.signalIsAbortSignal).toBe(true);
            expect(observed.signalIdentityStable).toBe(true);
            expect(observed.abortedWhileStreaming).toBe(false);
        });

        test("signal aborts when the consumer cancels the response body reader", async () => {
            const observations = await driveConsumerCancelledEventStream();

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
