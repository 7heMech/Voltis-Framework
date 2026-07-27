/**
 * A keyed latch a route handler parks on until the test releases it.
 *
 * The drain-budget scenario needs a request that does NOT finish and does NOT
 * unwind when its signal is aborted — that is the only way the drain reaches
 * its deadline instead of settling early. A fixed long sleep would model that
 * too, but would leave the handler parked long after the assertions are done;
 * a latch lets the test end the hold the moment it no longer needs it.
 *
 * Keyed per request (tests pass a fresh key), so no reset between tests is
 * needed even though the ES module cache keeps this class alive for the run.
 */
export class HandlerHoldGate
{
    // Safety net for a test that never releases: the hold expires on its own
    // rather than parking a handler for the rest of the run. The timer is
    // unref'd so a pending hold can never keep the process alive.
    private static readonly MAXIMUM_HOLD_MS: number = 10_000;

    private static readonly pendingReleases = new Map<string, () => void>();

    public static waitUntilReleased(holdKey: string): Promise<void>
    {
        return new Promise<void>((resolve) =>
        {
            const expiryTimer = setTimeout(() =>
            {
                HandlerHoldGate.pendingReleases.delete(holdKey);
                resolve();
            }, HandlerHoldGate.MAXIMUM_HOLD_MS);

            expiryTimer.unref();

            HandlerHoldGate.pendingReleases.set(holdKey, () =>
            {
                clearTimeout(expiryTimer);
                resolve();
            });
        });
    }

    /** Release a parked handler. A no-op for a key that is not (or no longer) held. */
    public static release(holdKey: string): void
    {
        const releaseHold = HandlerHoldGate.pendingReleases.get(holdKey);
        HandlerHoldGate.pendingReleases.delete(holdKey);

        releaseHold?.();
    }
}
