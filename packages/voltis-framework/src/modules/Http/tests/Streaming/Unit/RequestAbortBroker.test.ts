import { describe, expect, test } from "bun:test";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// The release fan-out logs through the global log() facade when a listener
// throws — a logger must exist for that path to be assertable at all.
ensureTestLoggerBootstrapped();

const slowTest = test.skipIf(slowTestsEnabled() === false);

/**
 * Unit coverage for the RequestAbortBroker in isolation — the per-request
 * composite abort authority behind `context.request.signal`, and the
 * request identity it hands log records, whose address hides secret query
 * values. Native requests are simulated with `new Request(...)` plus an
 * `AbortController` standing in for the client connection; no sockets are
 * involved.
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

/**
 * Records the order in which release listeners fire. `listenerNamed("a")`
 * returns a listener that appends its own name to `firedOrder` when it runs,
 * so ordering and exactly-once assertions read straight off one array.
 */
function createReleaseRecorder(): { readonly firedOrder: string[]; readonly listenerNamed: (name: string) => () => void }
{
    const firedOrder: string[] = [];

    return {
        firedOrder: firedOrder,
        listenerNamed: function (name: string): () => void
        {
            return function (): void
            {
                firedOrder.push(name);
            };
        },
    };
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

    test.each([
        ["after", false],
        ["before", true],
    ] as const)("a native abort for a body past Bun's transport ceiling, fired %s the broker is built, does not abort the broker: the client did not disconnect", (_moment, abortedBefore) =>
    {
        const nativeController = new AbortController();
        const ceilingReason = new DOMException("Request body exceeded maxRequestBodySize", "AbortError");
        const request = new Request("http://127.0.0.1/upload", { method: "POST", signal: nativeController.signal });

        if (abortedBefore === true)
        {
            nativeController.abort(ceilingReason);
        }

        const broker = RequestAbortBroker.fromNativeRequest(request);

        if (abortedBefore === false)
        {
            nativeController.abort(ceilingReason);
        }

        expect(request.signal.aborted).toBe(true);
        expect(broker.isAborted).toBe(false);
        expect(broker.signal.aborted).toBe(false);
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

    test("describeRequest() hides the value of each query parameter that may carry a secret, as every logged address does, and keeps the rest of the address as it was sent", () =>
    {
        // A stream opened from a mailed link: its token would otherwise
        // reach the log through any record of the stream's teardown.
        const { request } = nativeRequest("https://voltis.test/stream/export?reset_token=abc123&page=2&Signature=xyz");
        const broker = RequestAbortBroker.fromNativeRequest(request);

        expect(broker.describeRequest()).toEqual({
            method: "GET",
            url: "https://voltis.test/stream/export?reset_token=[hidden]&page=2&Signature=[hidden]",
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

    test("a throwing release listener is contained — the remaining listeners still fire and the failure is logged, not propagated", async () =>
    {
        // The release fan-out is what the shutdown drain's terminal
        // accounting hangs off (the registry untracks via onRelease). A
        // throw escaping here would unwind endAllForShutdown mid-loop and
        // abandon the requests it had not yet terminated.
        const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();

        try
        {
            const broker = RequestAbortBroker.standalone();
            const notifiedListeners: string[] = [];

            broker.onRelease(() =>
            {
                notifiedListeners.push("first");
                throw new Error("first listener exploded");
            });
            broker.onRelease(() =>
            {
                notifiedListeners.push("second");
            });

            expect(() => broker.release()).not.toThrow();
            expect(notifiedListeners).toEqual(["first", "second"]);

            await flushTestLogger();

            const fanOutFailures = capturingTransport.records().filter(
                (record) => record.message.includes("A release listener threw during the broker's release fan-out")
            );
            expect(fanOutFailures).toHaveLength(1);
        }
        finally
        {
            restoreLogger();
        }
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

describe("RequestAbortBroker.serverShutdownReason — the shared graceful-shutdown sentinel", () =>
{
    test("is an AbortError-named DOMException carrying the shutdown wording, so throwIfAborted() and library interop behave like any other abort reason", () =>
    {
        const sentinel = RequestAbortBroker.serverShutdownReason;

        expect(sentinel).toBeInstanceOf(DOMException);
        expect(sentinel.name).toBe("AbortError");
        expect(sentinel.message).toBe("The server is shutting down before the response completed.");
    });

    test("every read returns the same instance — the sentinel is a shared constant, not minted per access", () =>
    {
        // Teeth: turning the field into a getter that returned a fresh
        // DOMException would keep every shape assertion above green while
        // silently breaking every identity comparison built on it.
        const firstRead = RequestAbortBroker.serverShutdownReason;
        const secondRead = RequestAbortBroker.serverShutdownReason;

        expect(firstRead).toBe(secondRead);
    });

    test("the sentinel is distinguishable from the client-disconnect and heartbeat-failure reasons by identity and by message", () =>
    {
        const disconnectBroker = RequestAbortBroker.standalone();
        const heartbeatBroker = RequestAbortBroker.standalone();

        disconnectBroker.abortForClientDisconnect();
        heartbeatBroker.abortForHeartbeatFailure();

        expect(disconnectBroker.signal.reason).not.toBe(RequestAbortBroker.serverShutdownReason);
        expect(heartbeatBroker.signal.reason).not.toBe(RequestAbortBroker.serverShutdownReason);

        expect(RequestAbortBroker.serverShutdownReason.message).not.toContain("client disconnected");
        expect(RequestAbortBroker.serverShutdownReason.message).not.toContain("heartbeat");
    });
});

describe("RequestAbortBroker.abortForServerShutdown — draining an in-flight request", () =>
{
    test("fires the composite signal with the shared sentinel by identity, exactly once", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const events = trackAbortEvents(broker.signal);

        expect(broker.isAborted).toBe(false);

        broker.abortForServerShutdown();

        expect(broker.isAborted).toBe(true);
        expect(broker.signal.aborted).toBe(true);
        expect(events.count()).toBe(1);

        // Identity, not shape: consumers tell shutdown from a disconnect by
        // comparing against this exact instance.
        expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("every drained request shares the one sentinel instance — the fan-out reason is identity-comparable across brokers", () =>
    {
        const firstBroker = RequestAbortBroker.standalone();
        const secondBroker = RequestAbortBroker.standalone();
        const { request } = nativeRequest("https://voltis.test/stream");
        const nativeBroker = RequestAbortBroker.fromNativeRequest(request);

        firstBroker.abortForServerShutdown();
        secondBroker.abortForServerShutdown();
        nativeBroker.abortForServerShutdown();

        expect(firstBroker.signal.reason).toBe(secondBroker.signal.reason);
        expect(secondBroker.signal.reason).toBe(nativeBroker.signal.reason);
        expect(firstBroker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("throwIfAborted() throws the sentinel itself, so a producer awaiting the signal unwinds with the shutdown reason intact", () =>
    {
        const broker = RequestAbortBroker.standalone();
        broker.abortForServerShutdown();

        let thrownReason: unknown = null;

        try
        {
            broker.signal.throwIfAborted();
        }
        catch (abortReason)
        {
            thrownReason = abortReason;
        }

        expect(thrownReason).toBe(RequestAbortBroker.serverShutdownReason);
        expect(thrownReason).toBeInstanceOf(DOMException);
        expect((thrownReason as DOMException).name).toBe("AbortError");
    });

    test("is idempotent — repeated drain aborts leave the event count at one and the reason unchanged", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const events = trackAbortEvents(broker.signal);

        broker.abortForServerShutdown();
        broker.abortForServerShutdown();
        broker.abortForServerShutdown();

        expect(events.count()).toBe(1);
        expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("a broker already aborted for a client disconnect keeps its first reason — the drain never overwrites a request that died first", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const events = trackAbortEvents(broker.signal);

        broker.abortForClientDisconnect();
        broker.abortForServerShutdown();

        expect(events.count()).toBe(1);
        expect(broker.signal.reason).not.toBe(RequestAbortBroker.serverShutdownReason);
        expect((broker.signal.reason as DOMException).message).toContain("client disconnected");
    });

    test("a drain abort followed by a client disconnect keeps the sentinel — first abort wins in both directions", () =>
    {
        const broker = RequestAbortBroker.standalone();

        broker.abortForServerShutdown();
        broker.abortForClientDisconnect();
        broker.abortForHeartbeatFailure();

        expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("a caller-supplied abort reason wins over a later drain — abort(undefined) mints the platform's own AbortError, which the sentinel cannot replace", () =>
    {
        // `abort(undefined)` is spec-equivalent to `abort()`: the platform
        // mints a fresh AbortError DOMException. It is abort-class and
        // AbortError-named, so only an IDENTITY check tells it apart from
        // the shutdown sentinel — a shape check would call this a drain.
        const broker = RequestAbortBroker.standalone();

        broker.abort(undefined);
        broker.abortForServerShutdown();

        expect(broker.signal.reason).toBeInstanceOf(DOMException);
        expect((broker.signal.reason as DOMException).name).toBe("AbortError");
        expect(broker.signal.reason).not.toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("works on a standalone broker with no native signal — headless boots and hand-built contexts drain identically", () =>
    {
        const broker = RequestAbortBroker.standalone();

        expect(broker.describeRequest()).toBeNull();

        broker.abortForServerShutdown();

        expect(broker.isAborted).toBe(true);
        expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("a native abort arriving after the drain is a no-op — the sentinel survives a client that also disconnects mid-drain", () =>
    {
        const { controller, request } = nativeRequest("https://voltis.test/stream");
        const broker = RequestAbortBroker.fromNativeRequest(request);
        const events = trackAbortEvents(broker.signal);

        broker.abortForServerShutdown();
        controller.abort();

        expect(events.count()).toBe(1);
        expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("a drain abort after release still fires — release detaches only the native source, never the broker's own controller", () =>
    {
        const { request } = nativeRequest("https://voltis.test/stream");
        const broker = RequestAbortBroker.fromNativeRequest(request);
        const events = trackAbortEvents(broker.signal);

        broker.release();
        broker.abortForServerShutdown();

        expect(events.count()).toBe(1);
        expect(broker.signal.reason).toBe(RequestAbortBroker.serverShutdownReason);
    });
});

describe("RequestAbortBroker.onRelease — observing the terminal point", () =>
{
    test("a listener fires exactly once, when release() runs — not before", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const recorder = createReleaseRecorder();

        broker.onRelease(recorder.listenerNamed("only"));

        expect(recorder.firedOrder).toEqual([]);

        broker.release();

        expect(recorder.firedOrder).toEqual(["only"]);
    });

    test("a listener registered on an already-released broker fires immediately and synchronously", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const recorder = createReleaseRecorder();

        broker.release();
        broker.onRelease(recorder.listenerNamed("late"));

        // No await between registration and this assertion — a late
        // observer must not miss the terminal point it registered for.
        expect(recorder.firedOrder).toEqual(["late"]);
    });

    test("multiple listeners all fire, in registration order", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const recorder = createReleaseRecorder();

        broker.onRelease(recorder.listenerNamed("first"));
        broker.onRelease(recorder.listenerNamed("second"));
        broker.onRelease(recorder.listenerNamed("third"));

        broker.release();

        expect(recorder.firedOrder).toEqual(["first", "second", "third"]);
    });

    test("release() called twice notifies each listener only once — the terminal point is exactly-once, which is what untracking keys off", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const recorder = createReleaseRecorder();

        broker.onRelease(recorder.listenerNamed("first"));
        broker.onRelease(recorder.listenerNamed("second"));

        broker.release();
        broker.release();
        broker.release();

        expect(recorder.firedOrder).toEqual(["first", "second"]);
    });

    test("a listener registered from INSIDE another listener's callback runs exactly once, not twice — the pending list is cleared before notification", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const recorder = createReleaseRecorder();

        broker.onRelease(function (): void
        {
            recorder.firedOrder.push("outer");
            // Re-entrant registration during notification: the broker is
            // already marked released, so this fires immediately AND must
            // not also be picked up by the in-progress notification loop.
            broker.onRelease(recorder.listenerNamed("registered-during-notification"));
        });
        broker.onRelease(recorder.listenerNamed("after-outer"));

        broker.release();

        expect(recorder.firedOrder).toEqual(["outer", "registered-during-notification", "after-outer"]);
    });

    test("a listener that calls release() re-entrantly does not re-run the listener list", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const recorder = createReleaseRecorder();

        broker.onRelease(function (): void
        {
            recorder.firedOrder.push("re-entrant-caller");
            broker.release();
        });
        broker.onRelease(recorder.listenerNamed("second"));

        broker.release();

        expect(recorder.firedOrder).toEqual(["re-entrant-caller", "second"]);
    });

    test("releasing never aborts — a listener observes an un-fired signal, because normal completion is not a disconnect", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const abortedStatesObservedInListener: boolean[] = [];

        broker.onRelease(function (): void
        {
            abortedStatesObservedInListener.push(broker.signal.aborted);
        });

        broker.release();

        expect(abortedStatesObservedInListener).toEqual([false]);
        expect(broker.isAborted).toBe(false);
        expect(broker.signal.reason).toBeUndefined();
    });

    test("aborting alone never notifies release listeners — abort and release are separate lifecycle events", () =>
    {
        const broker = RequestAbortBroker.standalone();
        const recorder = createReleaseRecorder();

        broker.onRelease(recorder.listenerNamed("only"));

        broker.abortForClientDisconnect();
        broker.abortForServerShutdown();

        expect(recorder.firedOrder).toEqual([]);

        broker.release();

        expect(recorder.firedOrder).toEqual(["only"]);
    });

    test("a listener registered after an abort but before release still fires on release, and sees the abort reason", () =>
    {
        const broker = RequestAbortBroker.standalone();
        let reasonInsideListener: unknown = null;

        broker.abortForServerShutdown();
        broker.onRelease(function (): void
        {
            reasonInsideListener = broker.signal.reason;
        });

        expect(reasonInsideListener).toBeNull();

        broker.release();

        expect(reasonInsideListener).toBe(RequestAbortBroker.serverShutdownReason);
    });

    test("registering no listeners at all leaves release() a silent no-op", () =>
    {
        const broker = RequestAbortBroker.standalone();

        expect(() => broker.release()).not.toThrow();
        expect(broker.isAborted).toBe(false);
    });

    test("a throwing release listener is contained — the listeners registered after it still fire, and release() never throws", () =>
    {
        // The fan-out is what the shutdown drain's terminal accounting
        // hangs off (the registry untracks via onRelease): a throw escaping
        // release() would unwind endAllForShutdown mid-loop and abandon
        // the requests it had not yet terminated. The failure is logged
        // instead — asserted by the containment case in the release
        // describe above.
        const broker = RequestAbortBroker.standalone();
        const recorder = createReleaseRecorder();

        broker.onRelease(recorder.listenerNamed("before-thrower"));
        broker.onRelease(function (): void
        {
            throw new Error("release listener blew up");
        });
        broker.onRelease(recorder.listenerNamed("after-thrower"));

        expect(() => broker.release()).not.toThrow();

        expect(recorder.firedOrder).toEqual(["before-thrower", "after-thrower"]);

        // The broker stays consistent afterwards: released exactly once, a
        // second release() is a no-op rather than a partial replay...
        broker.release();
        expect(recorder.firedOrder).toEqual(["before-thrower", "after-thrower"]);

        // ...and a listener registered afterwards still fires immediately.
        broker.onRelease(recorder.listenerNamed("registered-after-failure"));
        expect(recorder.firedOrder).toEqual(["before-thrower", "after-thrower", "registered-after-failure"]);
    });
});

describe("abort reason survives garbage collection", () =>
{
    // Regression guard for a runtime GC fault (oven-sh/bun#34636, fixed in
    // Bun 1.4.0): an abort reason stored without a GC write barrier could
    // be collected while the signal was still live — leaving
    // `aborted === true` with `reason === undefined` — when the abort
    // originated inside a ReadableStream cancel() callback, exactly the
    // broker's client-disconnect path. The broker attaches no listener of
    // its own, so these cases pin the runtime contract directly: the
    // reason is read on LATER tasks, after the abort dispatch, where the
    // loss surfaced.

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
