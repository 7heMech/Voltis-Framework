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
 * The timeout is a hard window in milliseconds: finite, non-negative,
 * and no larger than {@link MAX_WINDOW_MS}, or
 * {@link InvalidSettlementTimeoutError} is thrown — `setTimeout` would
 * silently coerce anything else (including a beyond-32-bit delay, which
 * the runtime clamps to ~1ms) into a wait that means something
 * different from what the caller wrote.
 */
export class PromiseSettlement
{
    public static readonly displayName: string = "PromiseSettlement";

    /**
     * `setTimeout`'s 32-bit signed millisecond ceiling (~24.9 days).
     * Beyond it the runtime clamps the delay to ~1ms — silently
     * inverting the wait — so larger windows are rejected, not carried.
     */
    public static readonly MAX_WINDOW_MS: number = 2_147_483_647;

    /**
     * Whether the promise settles — fulfils OR rejects — within the
     * window. The race attaches its own rejection handler, so a promise
     * that fails while being timed never triggers the runtime's
     * unhandled-rejection report — the passed promise is thereby marked
     * handled. Its rejection stays available to handlers the caller
     * attaches, but nothing will report it unhandled: a caller who
     * cares about the failure must attach their own `.catch`.
     */
    public static async settledWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean>
    {
        PromiseSettlement.assertUsableWindow(timeoutMs);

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
        PromiseSettlement.assertUsableWindow(timeoutMs);

        return PromiseSettlement.raceAgainstWindow(
            promise.then(() => true),
            timeoutMs
        );
    }

    /**
     * Validated BEFORE the settlement signal is derived from the
     * caller's promise: deriving first would attach a `.then` chain
     * that is orphaned the moment this throws, and an orphaned chain
     * with no rejection handler files an unhandled-rejection report —
     * the very noise this class promises never to produce.
     */
    private static assertUsableWindow(timeoutMs: number): void
    {
        if (
            Number.isFinite(timeoutMs) === false
            || timeoutMs < 0
            || timeoutMs > PromiseSettlement.MAX_WINDOW_MS
        )
        {
            throw new InvalidSettlementTimeoutError(timeoutMs);
        }
    }

    /**
     * The shared race. The timer is always cleared so an expired or
     * abandoned wait never pins the event loop — processes relying on a
     * naturally draining loop (embedded shutdowns, test runners) exit on
     * time.
     */
    private static async raceAgainstWindow(settlementSignal: Promise<boolean>, timeoutMs: number): Promise<boolean>
    {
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
