import type { LeaseThreadTimer, LeaseThreadTimers } from "@voltis/modules/Queue/Worker/Types/LeaseThreadDependencies";

/** One timer a lease thread armed on the manual clock, as a test reads it. */
export type ManualTimer = {
    /** `repeat` for a renewal or ping interval, `once` for a deadline or the end of a watch. */
    readonly kind: "repeat" | "once";

    /** The interval of a repeating timer, or the delay of a one-off, in milliseconds. */
    readonly periodMs: number;

    /** When it next fires, on the manual clock. */
    readonly nextAtMs: number;
};

/** A timer as the clock holds it. */
type ArmedTimer = {
    readonly kind: "repeat" | "once";
    readonly periodMs: number;
    readonly sequence: number;
    readonly onFire: () => void;
    nextAtMs: number;
    isActive: boolean;
};

/**
 * The clock and timers a lease thread runs on in a test: nothing fires
 * until the test moves the clock on with {@link advance}, which fires every
 * timer that comes due on the way, in the order they come due, a repeating
 * one as often as its interval passes. A test can read which timers are
 * still armed, so it can prove a thread let go of every timer a job's lease
 * needed once the job ended.
 */
export class ManualLeaseThreadTimers implements LeaseThreadTimers
{
    public static readonly displayName: string = "ManualLeaseThreadTimers";

    private readonly armedTimers: ArmedTimer[] = [];
    private nowMs: number = 0;
    private armedCount: number = 0;

    public readonly now = (): number =>
    {
        return this.nowMs;
    };

    public readonly repeat = (intervalMs: number, onTick: () => void): LeaseThreadTimer =>
    {
        return this.arm("repeat", intervalMs, onTick);
    };

    public readonly once = (delayMs: number, onDue: () => void): LeaseThreadTimer =>
    {
        return this.arm("once", delayMs, onDue);
    };

    /**
     * Moves the clock on by `durationMs`, firing every timer that comes due
     * on the way, in order, each at its own time. A timer a fired callback
     * arms, or cancels, is armed or cancelled from that moment.
     */
    public advance(durationMs: number): void
    {
        if (Number.isSafeInteger(durationMs) === false || durationMs < 0)
        {
            throw new RangeError(`The manual clock moves on by a whole number of milliseconds, at least 0, not ${durationMs}.`);
        }

        const untilMs = this.nowMs + durationMs;

        for (let dueTimer = this.nextDueBy(untilMs); dueTimer !== null; dueTimer = this.nextDueBy(untilMs))
        {
            this.nowMs = dueTimer.nextAtMs;

            if (dueTimer.kind === "repeat")
            {
                dueTimer.nextAtMs += dueTimer.periodMs;
            }
            else
            {
                dueTimer.isActive = false;
            }

            dueTimer.onFire();
        }

        this.nowMs = untilMs;
    }

    /** Every timer still armed, in the order it was armed. */
    public active(): readonly ManualTimer[]
    {
        return this.armedTimers
            .filter((armedTimer) => armedTimer.isActive)
            .map((armedTimer): ManualTimer => ({
                kind: armedTimer.kind,
                periodMs: armedTimer.periodMs,
                nextAtMs: armedTimer.nextAtMs,
            }));
    }

    /** How many timers have been armed in all, cancelled and fired ones included. */
    public get totalArmed(): number
    {
        return this.armedCount;
    }

    private arm(kind: "repeat" | "once", periodMs: number, onFire: () => void): LeaseThreadTimer
    {
        if (Number.isSafeInteger(periodMs) === false || periodMs < 0 || (kind === "repeat" && periodMs === 0))
        {
            throw new RangeError(`A lease thread armed a ${kind} timer of ${periodMs}ms, which no system timer arms.`);
        }

        this.armedCount += 1;

        const armedTimer: ArmedTimer = {
            kind: kind,
            periodMs: periodMs,
            sequence: this.armedCount,
            onFire: onFire,
            nextAtMs: this.nowMs + periodMs,
            isActive: true,
        };

        this.armedTimers.push(armedTimer);

        return {
            cancel: () =>
            {
                armedTimer.isActive = false;
            },
        };
    }

    /** The active timer due soonest, no later than `untilMs`, the one armed first winning a tie. */
    private nextDueBy(untilMs: number): ArmedTimer | null
    {
        let soonest: ArmedTimer | null = null;

        for (const armedTimer of this.armedTimers)
        {
            const isSooner = soonest === null
                || armedTimer.nextAtMs < soonest.nextAtMs
                || (armedTimer.nextAtMs === soonest.nextAtMs && armedTimer.sequence < soonest.sequence);

            if (armedTimer.isActive && armedTimer.nextAtMs <= untilMs && isSooner)
            {
                soonest = armedTimer;
            }
        }

        return soonest;
    }
}
