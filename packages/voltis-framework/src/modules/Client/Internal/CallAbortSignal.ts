/**
 * The signal one call's requests are sent with, when the call has a time
 * limit: it aborts when the caller's own signal aborts, with that
 * signal's reason, or when the time limit passes, with the error
 * `makeTimeoutError` makes from the limit. A call with no time limit is
 * sent with the caller's signal itself, or with none.
 *
 * Built with a timer and a listener, not `AbortSignal.any()` and
 * `AbortSignal.timeout()`, so that the timer can be cleared, and so that
 * it runs in browsers older than `AbortSignal.any()`. `release()` clears
 * both once the call has its answer, so neither outlives the call.
 */
export class CallAbortSignal
{
    public static readonly displayName: string = "CallAbortSignal";

    private readonly controller: AbortController | null;
    private readonly callerSignal: AbortSignal | undefined;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private readonly abortWithCallerReason: () => void;

    /** The error the time limit ended the call with, or `null` while the limit has not passed. */
    private passedTimeLimitError: Error | null = null;

    private constructor(callerSignal: AbortSignal | undefined, hasTimeLimit: boolean)
    {
        this.callerSignal = callerSignal;
        this.controller = hasTimeLimit ? new AbortController() : null;

        this.abortWithCallerReason = (): void =>
        {
            this.abort(this.callerSignal?.reason);
        };
    }

    /**
     * The signal for one call. With a time limit, it starts the timer
     * and listens to the caller's signal; a caller's signal that has
     * already aborted aborts it at once, with its reason.
     */
    public static start(
        callerSignal: AbortSignal | undefined,
        timeoutMs: number | null,
        makeTimeoutError: (timeoutMs: number) => Error
    ): CallAbortSignal
    {
        const callSignal = new CallAbortSignal(callerSignal, timeoutMs !== null);

        if (timeoutMs === null)
        {
            return callSignal;
        }

        if (callerSignal?.aborted === true)
        {
            callSignal.abort(callerSignal.reason);

            return callSignal;
        }

        callerSignal?.addEventListener("abort", callSignal.abortWithCallerReason, { once: true });

        callSignal.timer = setTimeout(() =>
        {
            callSignal.passedTimeLimitError = makeTimeoutError(timeoutMs);
            callSignal.abort(callSignal.passedTimeLimitError);
        }, timeoutMs);

        return callSignal;
    }

    /** The signal to send the call's requests with, or `undefined` when nothing can end the call. */
    public get signal(): AbortSignal | undefined
    {
        return this.controller === null ? this.callerSignal : this.controller.signal;
    }

    /**
     * The error the time limit ended the call with, or `null` while the
     * limit has not passed. A call that failed after its limit passed
     * throws this, whatever the request itself failed with: a browser
     * may end an aborted request with an error of its own, and not with
     * the signal's reason.
     */
    public get timeoutError(): Error | null
    {
        return this.passedTimeLimitError;
    }

    /** Clears the timer and stops listening to the caller's signal, once the call has its answer or has failed. */
    public release(): void
    {
        if (this.timer !== null)
        {
            clearTimeout(this.timer);
            this.timer = null;
        }

        this.callerSignal?.removeEventListener("abort", this.abortWithCallerReason);
    }

    private abort(reason: unknown): void
    {
        this.release();
        this.controller?.abort(reason);
    }
}
