import { describe, expect, test } from "bun:test";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import type { EventStreamWriter } from "#voltis/modules/Http/Streaming/EventStreamWriter";
import { testContext, testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * The abort-broker threading contract: `Context.create` resolves ONE broker
 * per request and hands the SAME instance to both sides of the pair — the
 * request exposes its signal (`request.signal`) and the response's stream
 * writers surface it (`stream.signal`). These tests pin that single-broker
 * dual hand-off, the standalone defaulting when no broker is supplied, and
 * the `Last-Event-ID` reconnection accessor.
 */

/** Read a streamed response body to completion so no open stream outlives the test. */
// Capped drain: a stream that never ends fails the test loudly instead of
// stalling the runner to the per-test timeout (the engine suite's pattern).
async function drainToCompletion(body: ReadableStream<Uint8Array>, maximumReads: number = 64): Promise<Uint8Array[]>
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

describe("Context.create — one abort broker shared by request and response", () =>
{
    test("an explicit abort broker's signal IS context.request.signal — the same AbortSignal instance, not a copy", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const context = testContext(new Request("https://voltis.test/resource"), { abortBroker: broker });

        expect(context.request.signal).toBe(broker.signal);

        // Because it is the same instance, a broker abort is immediately
        // visible through the request-side accessor.
        broker.abortForClientDisconnect();
        expect(context.request.signal.aborted).toBe(true);
    });

    test("without a broker the request still exposes a working, un-aborted standalone signal", () =>
    {
        const context = testContext(new Request("https://voltis.test/resource"));

        expect(context.request.signal).toBeInstanceOf(AbortSignal);
        expect(context.request.signal.aborted).toBe(false);
        expect(context.request.signal.reason).toBeUndefined();
        expect(() => context.request.signal.throwIfAborted()).not.toThrow();

        // Stable identity across accesses — callers may capture it once.
        expect(context.request.signal).toBe(context.request.signal);
    });

    test("the single-broker dual hand-off: an event-stream writer's signal is the same instance as context.request.signal", async () =>
    {
        const context = testContext(new Request("https://voltis.test/events"));
        const captured: { signal: AbortSignal | null } = { signal: null };

        // Heartbeats are disabled so this plumbing test schedules no timer;
        // the producer sends one event and resolves, closing the stream.
        context.response.eventStream(async (stream: EventStreamWriter) =>
        {
            captured.signal = stream.signal;
            await stream.send("ready");
        }, { heartbeatIntervalMs: 0 });

        const body = context.response.body;
        expect(body).toBeInstanceOf(ReadableStream);

        const chunks = await drainToCompletion(body as ReadableStream<Uint8Array>);
        expect(chunks.length).toBeGreaterThanOrEqual(1);

        expect(captured.signal).not.toBeNull();
        expect(captured.signal).toBe(context.request.signal);
    });

    test("with an explicit broker, the writer signal, the request signal, and the broker signal are one instance", async () =>
    {
        const broker = RequestAbortBroker.standalone();
        const context = testContext(new Request("https://voltis.test/events"), { abortBroker: broker });
        const captured: { signal: AbortSignal | null } = { signal: null };

        context.response.eventStream(async (stream: EventStreamWriter) =>
        {
            captured.signal = stream.signal;
            await stream.send("ready");
        }, { heartbeatIntervalMs: 0 });

        await drainToCompletion(context.response.body as ReadableStream<Uint8Array>);

        expect(captured.signal).not.toBeNull();
        expect(captured.signal).toBe(broker.signal);
        expect(captured.signal).toBe(context.request.signal);
    });
});

describe("HttpRequest.fromBunRequest — abort broker defaulting", () =>
{
    test("without an abortBroker option the request defaults its own working standalone signal", () =>
    {
        const request = testRequest(new Request("https://voltis.test/resource"));

        expect(request.signal).toBeInstanceOf(AbortSignal);
        expect(request.signal.aborted).toBe(false);
        expect(() => request.signal.throwIfAborted()).not.toThrow();
        expect(request.signal).toBe(request.signal);
    });

    test("each request without a broker defaults its OWN broker — two requests never share a signal", () =>
    {
        const first = testRequest(new Request("https://voltis.test/one"));
        const second = testRequest(new Request("https://voltis.test/two"));

        expect(first.signal).not.toBe(second.signal);
    });

    test("an explicit abortBroker option backs request.signal directly", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const request = testRequest(new Request("https://voltis.test/resource"), { abortBroker: broker });

        expect(request.signal).toBe(broker.signal);

        broker.abort("finished with this connection");
        expect(request.signal.reason).toBe("finished with this connection");
    });
});

describe("HttpRequest.lastEventId — the SSE reconnection header", () =>
{
    test("returns the Last-Event-ID header value a reconnecting EventSource sends", () =>
    {
        const request = testRequest(
            new Request("https://voltis.test/events", { headers: { "Last-Event-ID": "42" } })
        );

        expect(request.lastEventId()).toBe("42");
    });

    test("returns null on a fresh connection with no Last-Event-ID header", () =>
    {
        const request = testRequest(new Request("https://voltis.test/events"));

        expect(request.lastEventId()).toBeNull();
    });

    test("returns an empty string as-is when the client sends an empty Last-Event-ID header — an empty value is not absence", () =>
    {
        const request = testRequest(
            new Request("https://voltis.test/events", { headers: { "Last-Event-ID": "" } })
        );

        expect(request.lastEventId()).toBe("");
    });

    test("finds the header case-insensitively via the Headers API — a lowercase last-event-id header is still returned", () =>
    {
        const request = testRequest(
            new Request("https://voltis.test/events", { headers: { "last-event-id": "evt-7" } })
        );

        expect(request.lastEventId()).toBe("evt-7");
    });

    test("carries an opaque token id verbatim — punctuation, slashes, and dots intact", () =>
    {
        const request = testRequest(
            new Request("https://voltis.test/events", { headers: { "Last-Event-ID": "01J0-ABC/xyz.7" } })
        );

        expect(request.lastEventId()).toBe("01J0-ABC/xyz.7");
    });
});
