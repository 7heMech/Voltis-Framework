import { InvalidSettlementTimeoutError } from "@voltis/modules/Utilities/PromiseSettlement/Errors/InvalidSettlementTimeoutError";

/**
 * Bounded waiting on a promise: "did it settle within this window?" —
 * without ever leaving a timer pinning the event loop, and without
 * racing into an unhandled-rejection report.
 *
 * Two contracts, chosen by what a rejection means to the caller:
 *
 * - {@link settledWithin} — a rejection counts as settled and is
 *   observed here. For teardown and drain races where "the wait is
 *   over" is all that matters; callers that care about the failure
 *   itself attach their own handlers to the original promise.
 * - {@link fulfilledWithin} — a rejection propagates. For waits where
 *   the failure is the caller's to handle, never to absorb.
 *
 * The timeout is a hard window in milliseconds: finite and
 * non-negative, or {@link InvalidSettlementTimeoutError} is thrown —
 * `setTimeout` would silently coerce anything else to zero.
 */
export class PromiseSettlement
{
    public static readonly displayName: string = "PromiseSettlement";

    /**
     * Whether the promise settles — fulfils OR rejects — within the
     * window. The rejection is observed by this race, so a promise that
     * fails while being timed never triggers the runtime's
     * unhandled-rejection report; the original promise keeps its
     * rejection for any handlers the caller attaches.
     */
    public static async settledWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean>
    {
        return PromiseSettlement.raceAgainstWindow(
            promise.then(() => true, () => true),
            timeoutMs
        );
    }

    /**
     * Whether the promise FULFILS within the window — a rejection
     * propagates to the caller instead of counting as a quiet
     * settlement.
     */
    public static async fulfilledWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean>
    {
        return PromiseSettlement.raceAgainstWindow(
            promise.then(() => true),
            timeoutMs
        );
    }

    /**
     * The shared race. The timer is always cleared so an expired or
     * abandoned wait never pins the event loop — processes relying on a
     * naturally draining loop (embedded shutdowns, test runners) exit on
     * time.
     */
    private static async raceAgainstWindow(settlementSignal: Promise<boolean>, timeoutMs: number): Promise<boolean>
    {
        if (Number.isFinite(timeoutMs) === false || timeoutMs < 0)
        {
            throw new InvalidSettlementTimeoutError(timeoutMs);
        }

        let windowTimer: ReturnType<typeof setTimeout> | null = null;

        try
        {
            return await Promise.race([
                settlementSignal,
                new Promise<boolean>((resolve) =>
                {
                    windowTimer = setTimeout(() => resolve(false), timeoutMs);
                }),
            ]);
        }
        finally
        {
            if (windowTimer !== null)
            {
                clearTimeout(windowTimer);
            }
        }
    }
}
