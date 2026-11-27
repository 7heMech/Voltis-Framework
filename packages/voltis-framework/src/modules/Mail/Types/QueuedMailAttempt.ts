/** What a delivery job tells the dispatcher about the attempt it is running. */
export type QueuedMailAttempt = {
    /** This attempt's number, the first being 1. */
    readonly number: number;

    /** Fires when the attempt should stop, as when it runs past its time. */
    readonly signal: AbortSignal;
};
