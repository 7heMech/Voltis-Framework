import { describe, expect, test } from "bun:test";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

const slowTest = test.skipIf(slowTestsEnabled() === false);

/**
 * Unit coverage for the RequestAbortBroker in isolation — the per-request
 * composite abort authority behind `context.request.signal`. Native requests
 * are simulated with `new Request(...)` plus an `AbortController` standing in
 * for the client connection; no sockets are involved.
 */

/** Count `abort` events observed on a signal, for exactly-once assertions. */
function trackAbortEvents(signal: AbortSignal): { count: () => number }
{
    let observed = 0;

    signal.addEventListener("abort", () =>
    {
        observed += 1;
    });

    return { count: () => observed };
}

/** A native Bun request whose disconnect the test controls via the returned controller. */
function nativeRequest(url: string, init: RequestInit = {}): { controller: AbortController; request: Request }
{
    const controller = new AbortController();
    const request = new Request(url, { ...init, signal: controller.signal });

    return { controller: controller, request: request };
}

describe("RequestAbortBroker.fromNativeRequest — native disconnect wiring", () =>
{
    test("a native abort fires the composite signal exactly once, with a DOMException named AbortError describing the client disconnect", () =>
    {
        const { controller, request } = nativeRequest("https://voltis.test/stream");
        const broker = RequestAbortBroker.fromNativeRequest(request);
        const events = trackAbortEvents(broker.signal);

        expect(broker.isAborted).toBe(false);
        expect(broker.signal.aborted).toBe(false);

        controller.abort();

        // Fixture sanity: the Request's own signal follows the init controller,
        // so the broker really was fed a fired native signal.
        expect(request.signal.aborted).toBe(true);

        expect(broker.isAborted).toBe(true);
        expect(events.count()).toBe(1);

        const reason = broker.signal.reason;
        expect(reason).toBeInstanceOf(DOMException);
        expect((reason as DOMException).name).toBe("AbortError");
        expect((reason as DOMException).message).toContain("client disconnected");
    });

    test("abort sources firing after a native abort are no-ops — the composite event count stays at one and the disconnect reason is kept", () =>
    {
        const { controller, request } = nativeRequest("https://voltis.test/stream");
        const broker = RequestAbortBroker.fromNativeRequest(request);
        const events = trackAbortEvents(broker.signal);

        controller.abort();
        broker.abortForHeartbeatFailure();
        broker.abortForClientDisconnect();
        broker.abort(new Error("a late custom reason"));

        expect(events.count()).toBe(1);

        const message = (broker.signal.reason as DOMException).message;
        expect(message).toContain("client disconnected");
        expect(message).not.toContain("heartbeat");
    });

    test("a native signal already aborted at construction aborts the composite synchronously, with the framework's own client-disconnect reason", () =>
    {
        const controller = new AbortController();
        controller.abort();

        const request = new Request("https://voltis.test/stream", { signal: controller.signal });
        const broker = RequestAbortBroker.fromNativeRequest(request);

        // No awaits between construction and these assertions — the
        // propagation must be synchronous so handlers never start work
        // for a connection that died between accept and dispatch.
        expect(broker.isAborted).toBe(true);
        expect(broker.signal.aborted).toBe(true);

        const reason = broker.signal.reason;
        expect(reason).toBeInstanceOf(DOMException);
        expect((reason as DOMException).name).toBe("AbortError");
        expect((reason as DOMException).message).toContain("client disconnected");

        // The broker mints its own reason rather than forwarding the
        // native one, so logs always carry the framework's wording.
        expect(reason).not.toBe(request.signal.reason);
    });

    test("describeRequest() returns the method and url captured from the native request", () =>
    {
        const { request } = nativeRequest("https://voltis.test/stream/export", { method: "POST" });
        const broker = RequestAbortBroker.fromNativeRequest(request);

        expect(broker.describeRequest()).toEqual({
            method: "POST",
            url: "https://voltis.test/stream/export",
        });
    });
});

describe("RequestAbortBroker.standalone — no native source", () =>
{
    test("starts un-aborted with no request identity, and remains fully abortable via the named methods", () =>
    {
        const broker = RequestAbortBroker.standalone();

        expect(broker.isAborted).toBe(false);
        expect(broker.signal.aborted).toBe(false);
        expect(broker.describeRequest()).toBeNull();

        broker.abortForClientDisconnect();

        expect(broker.isAborted).toBe(true);
        const reason = broker.signal.reason;
        expect(reason).toBeInstanceOf(DOMException);
        expect((reason as DOMException).name).toBe("AbortError");
        expect((reason as DOMException).message).toContain("client disconnected");
    });

    test("abort(reason) surfaces a caller-supplied reason verbatim — object identity and primitive values preserved", () =>
    {
        const errorBroker = RequestAbortBroker.standalone();
        const upstreamReason = new Error("upstream cancelled");

        errorBroker.abort(upstreamReason);

        expect(errorBroker.isAborted).toBe(true);
        expect(errorBroker.signal.reason).toBe(upstreamReason);

        const stringBroker = RequestAbortBroker.standalone();
        stringBroker.abort("server shutting down");

        expect(stringBroker.signal.reason).toBe("server shutting down");
    });
});

describe("Abort idempotence — the first reason wins", () =>
{
    test("client disconnect followed by heartbeat failure keeps the client-disconnect reason", () =>
    {
        const broker = RequestAbortBroker.standalone();

        broker.abortForClientDisconnect();
        broker.abortForHeartbeatFailure();

        const message = (broker.signal.reason as DOMException).message;
        expect(message).toContain("client disconnected");
        expect(message).not.toContain("heartbeat");
    });

    test("heartbeat failure followed by client disconnect keeps the heartbeat-failure reason", () =>
    {
        const broker = RequestAbortBroker.standalone();

        broker.abortForHeartbeatFailure();
        broker.abortForClientDisconnect();

        const message = (broker.signal.reason as DOMException).message;
        expect(message).toContain("heartbeat write failed");
        expect(message).not.toContain("disconnected");
    });

    test("the two named abort reasons are distinct AbortError DOMExceptions with different messages", () =>
    {
        const disconnectBroker = RequestAbortBroker.standalone();
        const heartbeatBroker = RequestAbortBroker.standalone();

        disconnectBroker.abortForClientDisconnect();
        heartbeatBroker.abortForHeartbeatFailure();

        const disconnectReason = disconnectBroker.signal.reason as DOMException;
        const heartbeatReason = heartbeatBroker.signal.reason as DOMException;

        // Both are fetch-compatible AbortError DOMExceptions...
        expect(disconnectReason).toBeInstanceOf(DOMException);
        expect(heartbeatReason).toBeInstanceOf(DOMException);
        expect(disconnectReason.name).toBe("AbortError");
        expect(heartbeatReason.name).toBe("AbortError");

        // ...but the messages tell the two failure modes apart.
        expect(disconnectReason.message).toContain("client disconnected");
        expect(heartbeatReason.message).toContain("heartbeat write failed");
        expect(disconnectReason.message).not.toBe(heartbeatReason.message);
    });

    test("a caller-supplied abort reason is not replaced by a later named abort", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const customReason = new Error("upstream source ended");

        broker.abort(customReason);
        broker.abortForClientDisconnect();
        broker.abortForHeartbeatFailure();

        expect(broker.signal.reason).toBe(customReason);
    });
});

describe("RequestAbortBroker.release — detaching from the native signal", () =>
{
    test("a native abort after release never fires the composite signal — the listener is removed", () =>
    {
        const { controller, request } = nativeRequest("https://voltis.test/stream");
        const broker = RequestAbortBroker.fromNativeRequest(request);
        const events = trackAbortEvents(broker.signal);

        broker.release();
        controller.abort();

        expect(events.count()).toBe(0);
        expect(broker.isAborted).toBe(false);
        expect(broker.signal.aborted).toBe(false);
    });

    test("release is idempotent and never aborts — the signal stays readable and un-fired", () =>
    {
        const { request } = nativeRequest("https://voltis.test/stream");
        const broker = RequestAbortBroker.fromNativeRequest(request);

        broker.release();
        broker.release();

        expect(broker.isAborted).toBe(false);
        expect(broker.signal.aborted).toBe(false);
        expect(broker.signal.reason).toBeUndefined();
        expect(() => broker.signal.throwIfAborted()).not.toThrow();
    });

    test("a direct abort after release still fires the composite — release detaches only the native source, not the broker's own controller", () =>
    {
        const { controller, request } = nativeRequest("https://voltis.test/stream");
        const broker = RequestAbortBroker.fromNativeRequest(request);
        const events = trackAbortEvents(broker.signal);

        broker.release();
        broker.abortForClientDisconnect();

        expect(broker.isAborted).toBe(true);
        expect(events.count()).toBe(1);
        expect((broker.signal.reason as DOMException).message).toContain("client disconnected");

        // The (now-detached) native source firing afterwards changes nothing.
        controller.abort();
        expect(events.count()).toBe(1);
    });

    test("release after an abort leaves the aborted state and reason frozen and readable", () =>
    {
        const broker = RequestAbortBroker.standalone();

        broker.abortForClientDisconnect();
        const reasonBeforeRelease = broker.signal.reason;

        broker.release();

        expect(broker.isAborted).toBe(true);
        expect(broker.signal.aborted).toBe(true);
        expect(broker.signal.reason).toBe(reasonBeforeRelease);
    });
});

describe("Signal and isAborted accessors", () =>
{
    test("signal returns the same AbortSignal instance on every access — the identity the writers and request share", () =>
    {
        const standaloneBroker = RequestAbortBroker.standalone();
        expect(standaloneBroker.signal).toBe(standaloneBroker.signal);

        const { request } = nativeRequest("https://voltis.test/stream");
        const nativeBroker = RequestAbortBroker.fromNativeRequest(request);
        expect(nativeBroker.signal).toBe(nativeBroker.signal);
    });

    test("isAborted mirrors signal.aborted through the whole lifecycle", () =>
    {
        const broker = RequestAbortBroker.standalone();

        expect(broker.isAborted).toBe(broker.signal.aborted);
        expect(broker.isAborted).toBe(false);

        broker.abortForClientDisconnect();

        expect(broker.isAborted).toBe(broker.signal.aborted);
        expect(broker.isAborted).toBe(true);
    });
});

describe("abort-reason GC pin", () =>
{
    // Regression guard for a Bun <= 1.3.14 GC fault (oven-sh/bun#34636):
    // an abort reason held only in the signal's native slot could be
    // garbage-collected when no "abort" listener was attached — leaving
    // `aborted === true` with `reason === undefined` — when the abort
    // originated inside a ReadableStream cancel() callback, exactly the
    // broker's client-disconnect path. The broker pins the reason with a
    // persistent no-op listener; these cases read the reason on LATER
    // tasks, after the abort dispatch, where the loss used to surface.

    test("the disconnect reason survives to a later task when the abort fires inside a stream cancel callback", async () =>
    {
        const broker = RequestAbortBroker.standalone();

        const stream = new ReadableStream({
            cancel: function ()
            {
                broker.abortForClientDisconnect();
            },
        });

        await stream.getReader().cancel(new Error("client walked away"));
        await Bun.sleep(10);

        expect(broker.isAborted).toBe(true);

        const reason = broker.signal.reason;
        expect(reason).toBeInstanceOf(DOMException);
        expect((reason as DOMException).name).toBe("AbortError");
        expect((reason as DOMException).message).toContain("client disconnected");
    });

    // The loss was probabilistic — natural GC inside ~10ms idle windows,
    // roughly 3-6 of 60 iterations bare on an affected Bun — so the pin's
    // real teeth need repetition. Seconds-scale, hence slow-gated.
    slowTest("the reason is never lost across repeated natural-GC windows (60 stream-cancel aborts, each read one task later)", async () =>
    {
        let lostCount = 0;

        for (let iteration = 0; iteration < 60; iteration += 1)
        {
            const broker = RequestAbortBroker.standalone();

            const stream = new ReadableStream({
                cancel: function ()
                {
                    broker.abortForClientDisconnect();
                },
            });

            const reader = stream.getReader();
            await Bun.sleep(10);
            await reader.cancel(new Error("client walked away"));
            await Bun.sleep(10);

            if (broker.signal.aborted === true && broker.signal.reason === undefined)
            {
                lostCount += 1;
            }
        }

        expect(lostCount).toBe(0);
    });
});
