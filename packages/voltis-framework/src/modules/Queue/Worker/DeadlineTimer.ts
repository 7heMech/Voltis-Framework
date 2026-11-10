import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * A timeout that can run longer than one `setTimeout` can: past
 * {@link PromiseSettlement.MAX_WINDOW_MS}, `setTimeout` fires after about
 * 1ms instead. A lease thread's deadline is a job's timeout plus a grace
 * period, and a timeout may be as long as that limit, so the deadline can
 * run past it. A schedule entry's next run can be further off still: a
 * month, or a year.
 *
 * The wait is armed in steps, none longer than the limit, each one armed
 * again for what is left when the one before it fires, so the timer
 * expires no earlier than the delay it was given.
 */
export class DeadlineTimer
{
    public static readonly displayName: string = "DeadlineTimer";

    private currentStepTimer: ReturnType<typeof setTimeout> | null = null;

    /** Whether the timer holds its process open while it waits. */
    private holdsProcessOpen: boolean = true;

    private constructor(
        private remainingMs: number,
        private readonly onExpired: () => void
    ) {}

    /**
     * Starts a timer that calls `onExpired` once `delayMs` has passed,
     * unless it is cancelled first. `delayMs` is a whole number of
     * milliseconds, from 0 to the largest safe integer.
     */
    public static start(delayMs: number, onExpired: () => void): DeadlineTimer
    {
        if (Number.isSafeInteger(delayMs) === false || delayMs < 0)
        {
            throw new RangeError(`A deadline timer's delay must be a whole number of milliseconds, at least 0, got ${delayMs}.`);
        }

        const timer = new DeadlineTimer(delayMs, onExpired);

        timer.armNextStep();

        return timer;
    }

    /**
     * Lets the process end while the timer waits, for this step and every
     * later one. For a wait that work elsewhere keeps the process alive
     * for, and that a process with nothing else to do should not stay up
     * for.
     */
    public allowProcessToEnd(): this
    {
        this.holdsProcessOpen = false;
        this.currentStepTimer?.unref();

        return this;
    }

    /** Stops the timer, so `onExpired` is never called. Idempotent. */
    public cancel(): void
    {
        if (this.currentStepTimer === null)
        {
            return;
        }

        clearTimeout(this.currentStepTimer);
        this.currentStepTimer = null;
    }

    private armNextStep(): void
    {
        const stepMs = Math.min(this.remainingMs, PromiseSettlement.MAX_WINDOW_MS);

        this.currentStepTimer = setTimeout(() => this.finishStep(stepMs), stepMs);

        if (this.holdsProcessOpen === false)
        {
            this.currentStepTimer.unref();
        }
    }

    private finishStep(stepMs: number): void
    {
        this.remainingMs -= stepMs;

        if (this.remainingMs > 0)
        {
            this.armNextStep();

            return;
        }

        this.currentStepTimer = null;
        this.onExpired();
    }
}
