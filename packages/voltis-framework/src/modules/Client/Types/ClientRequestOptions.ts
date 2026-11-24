/**
 * What a call can be given beside its path and its input.
 */
export type ClientRequestOptions = {
    /**
     * Ends the request when it is aborted: an `AbortController`'s
     * signal, to cancel a request a page no longer wants, or
     * `AbortSignal.timeout(milliseconds)`, to give one a time limit. The
     * call then rejects with the signal's reason, which is `fetch()`'s
     * own error, passed on unchanged.
     */
    readonly signal?: AbortSignal;
};
