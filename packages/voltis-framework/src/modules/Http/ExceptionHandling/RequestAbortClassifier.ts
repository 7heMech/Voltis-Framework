import type { ScopeFailureReason } from "@voltis/modules/Container/Types/ScopeOutcome";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";

/**
 * Tells work that unwound because its request was aborted apart from
 * work that failed on its own, reading the request's abort signal. The
 * kernel uses it to keep an aborted request's unwind off the global and
 * default exception handler layers; the kernel, the controller action
 * invoker and the stream engine use it to record why a request scope
 * failed, so the same abort is recorded the same way wherever it
 * surfaces.
 */
export class RequestAbortClassifier
{
    public static readonly displayName: string = "RequestAbortClassifier";

    /**
     * Whether a handler error is the unwind of an aborted request signal:
     * the request's composite abort signal has fired AND the error is
     * abort-class — either the signal's own reason (e.g. an upstream
     * `fetch` rejected with it) or any `AbortError`-named `DOMException`.
     * The server-shutdown abort satisfies this by design (its shared
     * sentinel is an `AbortError`-named `DOMException` and IS the signal's
     * reason), so shutdown unwinds ride the same quiet suppression as
     * client disconnects. An unrelated error thrown while the signal
     * happens to be aborted still takes the normal exception path.
     */
    public static isRequestAbortError(error: unknown, signal: AbortSignal): boolean
    {
        if (signal.aborted === false)
        {
            return false;
        }

        if (error === signal.reason)
        {
            return true;
        }

        return error instanceof DOMException && error.name === "AbortError";
    }

    /**
     * Whether the request's signal was aborted by the graceful-shutdown
     * drain rather than by the client: an identity check against the
     * broker's shared sentinel.
     */
    public static isServerShutdownAbort(signal: AbortSignal): boolean
    {
        return signal.reason === RequestAbortBroker.serverShutdownReason;
    }

    /**
     * Why the request's scope failed, for a request whose signal has
     * already fired: `shutdown` when the drain aborted it, otherwise
     * `disconnected`.
     */
    public static abortFailureReason(signal: AbortSignal): ScopeFailureReason
    {
        return RequestAbortClassifier.isServerShutdownAbort(signal) ? "shutdown" : "disconnected";
    }

    /**
     * Why the request's scope failed when its handler threw `error`: the
     * abort's reason when the error is the request's abort unwinding the
     * handler, otherwise `threw`.
     */
    public static failureReasonForThrow(error: unknown, signal: AbortSignal): ScopeFailureReason
    {
        if (RequestAbortClassifier.isRequestAbortError(error, signal))
        {
            return RequestAbortClassifier.abortFailureReason(signal);
        }

        return "threw";
    }
}
