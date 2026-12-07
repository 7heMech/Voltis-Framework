/**
 * Waits on an abort signal, for a fixture's stream producer that stays
 * open until its stream ends: the server tells a producer its stream
 * has ended by aborting the signal the producer was handed.
 *
 * The wait has no bound of its own. A suite that holds a stream open
 * this way ends it from outside, as `OpenedEventStream`'s teardown
 * does, so no producer is left waiting after its case.
 */
export class AbortSignalWaiter
{
    public static readonly displayName: string = "AbortSignalWaiter";

    /** Resolves once `signal` is aborted, and at once when it already has been. */
    public static untilAborted(signal: AbortSignal): Promise<void>
    {
        return new Promise((resolve) =>
        {
            if (signal.aborted)
            {
                resolve();

                return;
            }

            signal.addEventListener("abort", () =>
            {
                resolve();
            }, { once: true });
        });
    }
}
