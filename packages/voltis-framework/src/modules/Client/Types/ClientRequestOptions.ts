/**
 * What a call can be given beside its path and its input.
 */
export type ClientRequestOptions = {
    /**
     * Ends the request when it is aborted: an `AbortController`'s
     * signal, to cancel a request a page no longer wants, or
     * `AbortSignal.timeout(milliseconds)`, to give one a time limit of
     * its own. The call then rejects with the signal's reason, which is
     * `fetch()`'s own error, passed on unchanged.
     */
    readonly signal?: AbortSignal;

    /**
     * How long this call waits for the server, in milliseconds, in place
     * of the client's `timeoutMs`, for a call that is meant to take
     * longer, or that should give up sooner. `null` waits with no limit.
     * The same values as the client's option are taken, and any other
     * value rejects the call with a `RangeError` before anything is sent.
     */
    readonly timeoutMs?: number | null;
};
