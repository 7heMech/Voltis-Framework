import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { LoggedRequestAddress } from "#voltis/modules/Http/ExceptionHandling/LoggedRequestAddress";
import { TransportCeilingRejection } from "#voltis/modules/Http/TransportCeilingRejection";
import { log } from "#voltis/modules/Logging/Helpers/log";

/**
 * The framework-owned, per-request abort authority — one composite
 * `AbortSignal` that fires when the client is gone, regardless of which
 * evidence source noticed first.
 *
 * Bun's native `request.signal` is historically unreliable on client
 * disconnect (oven-sh/bun#4517), while `ReadableStream.cancel()` on a
 * streamed response body is guaranteed to fire. Rather than expose either
 * primitive directly, the framework brokers every disconnect source into
 * one signal it owns:
 *
 *   (a) the native `request.signal` abort event (belt-and-braces — when it
 *       fires it is truthful, it just cannot be relied upon alone);
 *   (b) `ReadableStream.cancel()` from a framework-built streamed response
 *       (the reliable source — see `StreamedResponseBody`);
 *   (c) a failed SSE heartbeat write (the connection died without either
 *       of the above firing — see `EventStreamHeartbeat`).
 *
 * Userland reads the composite signal via `context.request.signal` and
 * passes it wherever an `AbortSignal` is accepted (`fetch`, drivers), so an
 * abandoned request stops its upstream work. Abort reasons are
 * `DOMException`s named `AbortError`, matching what `fetch` aborts produce,
 * so `signal.throwIfAborted()` and `signal.reason` behave as expected.
 *
 * Beyond disconnect evidence, graceful shutdown aborts the same signal:
 * `abortForServerShutdown()` fires the shared {@link serverShutdownReason}
 * sentinel when the server drains in-flight requests, so producers and
 * handlers stop their upstream work through the one signal they already
 * observe. Consumers distinguish the cases by identity against that
 * sentinel when they need to. A streamed response whose session ended
 * is aborted the same way, with {@link sessionEndedReason}. A request
 * whose body Bun cuts off at its transport ceiling is not aborted, though
 * Bun aborts the native signal for it: its client did not leave.
 *
 * One broker exists per request: constructed in `HttpServer`'s fetch
 * closure and threaded into both `HttpRequest` (the read side) and
 * `HttpResponse` (the write side — stream teardown aborts it) via
 * `Context.create`. `standalone()` backs hand-built test contexts and
 * headless boots with a fully functional, native-source-free broker.
 */
export class RequestAbortBroker
{
    public static readonly displayName: string = "RequestAbortBroker";

    /**
     * The shared abort reason for a server-shutdown drain — one identity
     * sentinel fanned out to every live request, mirroring
     * `StreamedResponseBody.bodyDiscardedReason`. It stays an
     * `AbortError`-named `DOMException` (the broker's documented reason
     * contract, so `throwIfAborted()` and library interop hold); code that
     * must tell shutdown apart from a client disconnect compares
     * `signal.reason` against this sentinel by identity.
     */
    public static readonly serverShutdownReason: DOMException = new DOMException(
        "The server is shutting down before the response completed.",
        "AbortError"
    );

    /**
     * The shared abort reason for a streamed response that was ended
     * because its session ended. It is an `AbortError`-named
     * `DOMException`, as every reason here is, and code that must tell
     * this ending from a client disconnect or a shutdown compares
     * `signal.reason` against this sentinel by identity.
     */
    public static readonly sessionEndedReason: DOMException = new DOMException(
        "The session this response was streamed for ended before the response completed.",
        "AbortError"
    );

    private readonly controller: AbortController;
    private nativeSignal: AbortSignal | null;
    private nativeAbortListener: (() => void) | null;
    private readonly describedMethod: string | null;
    private readonly describedUrl: string | null;
    private released: boolean;
    private releaseListeners: Array<() => void>;

    private constructor(nativeSignal: AbortSignal | null, describedMethod: string | null, describedUrl: string | null)
    {
        this.controller = new AbortController();
        this.nativeSignal = nativeSignal;
        this.nativeAbortListener = null;
        this.describedMethod = describedMethod;
        this.describedUrl = describedUrl;
        this.released = false;
        this.releaseListeners = [];

        if (nativeSignal !== null)
        {
            this.wireNativeSignal(nativeSignal);
        }
    }

    /**
     * Create a broker wired to a Bun `Request`'s native signal — the
     * production path, called once per request in the server's fetch
     * closure. The request's method and URL are captured as cheap strings
     * so stream error logs can identify the request without holding the
     * `Request` itself.
     */
    public static fromNativeRequest(bunRequest: Request): RequestAbortBroker
    {
        return new RequestAbortBroker(bunRequest.signal, bunRequest.method, bunRequest.url);
    }

    /**
     * Create a broker with no native source — for hand-built test contexts
     * and headless boots. Fully functional: stream cancellation and
     * heartbeat failure still abort it, and tests may abort it directly.
     */
    public static standalone(): RequestAbortBroker
    {
        return new RequestAbortBroker(null, null, null);
    }

    /**
     * The composite abort signal — the only signal userland ever sees.
     */
    public get signal(): AbortSignal
    {
        return this.controller.signal;
    }

    public get isAborted(): boolean
    {
        return this.controller.signal.aborted;
    }

    /**
     * The captured request identity for log context (`null` on standalone
     * brokers). Read where no request object is in scope: by the stream
     * engine, the request-body stream and the response when they log a
     * stream's teardown. The address is written as every log record
     * writes one, with the value of each query parameter that may carry a
     * secret hidden (`LoggedRequestAddress`), so a link's token never
     * reaches the log through a stream that failed.
     */
    public describeRequest(): { readonly method: string; readonly url: string } | null
    {
        if (this.describedMethod === null || this.describedUrl === null)
        {
            return null;
        }

        return { method: this.describedMethod, url: LoggedRequestAddress.hidingSecrets(this.describedUrl) };
    }

    /**
     * Abort because the client disconnected before the response completed.
     * Idempotent — the first abort wins and later calls are no-ops
     * (standard `AbortController` semantics).
     */
    public abortForClientDisconnect(): void
    {
        this.controller.abort(
            new DOMException("The client disconnected before the response completed.", "AbortError")
        );
    }

    /**
     * Abort because an SSE heartbeat write failed — the connection died
     * without the native signal or a stream cancellation firing first.
     */
    public abortForHeartbeatFailure(): void
    {
        this.controller.abort(
            new DOMException("The connection was lost — a heartbeat write failed.", "AbortError")
        );
    }

    /**
     * Abort because the server is draining for shutdown — fanned out by
     * `HttpServer.stop()` through the active-request registry so every
     * live request's signal fires with the one shared
     * {@link serverShutdownReason} sentinel. Idempotent, like every abort.
     */
    public abortForServerShutdown(): void
    {
        this.controller.abort(RequestAbortBroker.serverShutdownReason);
    }

    /**
     * Abort because the session the response is streamed for ended, so
     * the producer's upstream work stops through the signal it already
     * observes. Called by the stream's own session-end ending.
     * Idempotent, like every abort.
     */
    public abortForSessionEnd(): void
    {
        this.controller.abort(RequestAbortBroker.sessionEndedReason);
    }

    /**
     * Abort with a caller-supplied reason. Prefer the named methods above;
     * this exists for tests and for propagating an upstream cancellation
     * reason verbatim.
     */
    public abort(reason: unknown): void
    {
        this.controller.abort(reason);
    }

    /**
     * Observe the broker's terminal point: the listener fires exactly once,
     * when {@link release} runs — or immediately when the broker is already
     * released. The active-request registry keys its untracking off this,
     * because release-exactly-once IS the request's terminal invariant.
     */
    public onRelease(releaseListener: () => void): void
    {
        if (this.released === true)
        {
            releaseListener();
            return;
        }

        this.releaseListeners.push(releaseListener);
    }

    /**
     * Detach from the native signal and drop the listener. Called exactly
     * once per request at its terminal point: by the fetch closure for
     * buffered responses, or by the stream teardown for streamed ones.
     *
     * Releasing NEVER aborts — normal completion is not a disconnect, so a
     * request that finishes cleanly has a signal that simply never fired.
     * Idempotent; the signal object itself remains readable afterwards
     * (its aborted state is frozen at whatever it was).
     */
    public release(): void
    {
        if (this.released === true)
        {
            return;
        }

        this.released = true;

        if (this.nativeSignal !== null && this.nativeAbortListener !== null)
        {
            this.nativeSignal.removeEventListener("abort", this.nativeAbortListener);
        }

        this.nativeSignal = null;
        this.nativeAbortListener = null;

        this.notifyReleaseListeners();
    }

    /**
     * Fire every registered release listener exactly once, clearing the
     * list first so a listener registered DURING notification (via
     * `onRelease` on an already-released broker) is not re-run.
     */
    private notifyReleaseListeners(): void
    {
        const releaseListenersToNotify = this.releaseListeners;
        this.releaseListeners = [];

        for (const releaseListener of releaseListenersToNotify)
        {
            try
            {
                releaseListener();
            }
            catch (releaseListenerError)
            {
                // One throwing listener must not skip the rest: this
                // fan-out is what the shutdown drain's terminal accounting
                // hangs off, and an escaping throw would unwind
                // endAllForShutdown mid-loop, abandoning the requests it
                // had not yet terminated.
                log().channel("HTTP").error(
                    "A release listener threw during the broker's release fan-out — continuing with the remaining listeners.",
                    {
                        error: ThrownValueDescriber.messageOf(releaseListenerError),
                    }
                );
            }
        }
    }

    private wireNativeSignal(nativeSignal: AbortSignal): void
    {
        // A request can arrive already aborted (the client vanished between
        // accept and dispatch) — propagate synchronously so the aborted
        // state is observable before any handler work runs; the kernel
        // short-circuits dispatch for requests already aborted at entry.
        if (nativeSignal.aborted === true)
        {
            this.handleNativeAbort(nativeSignal);
            return;
        }

        this.nativeAbortListener = () =>
        {
            this.handleNativeAbort(nativeSignal);
        };

        nativeSignal.addEventListener("abort", this.nativeAbortListener, { once: true });
    }

    /**
     * Bun fires the native signal for a client that left, and for a body
     * past its transport ceiling, just before it rejects the read. The
     * second must not abort the broker: its consumers take an aborted
     * signal for an abandoned request, and would log and unwind this one
     * as a disconnect. The rejected read already ends it as a 413.
     */
    private handleNativeAbort(nativeSignal: AbortSignal): void
    {
        if (TransportCeilingRejection.matches(nativeSignal.reason))
        {
            return;
        }

        this.abortForClientDisconnect();
    }
}
