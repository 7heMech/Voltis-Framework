import type { ScheduleTimer, ScheduleTimerStarter } from "#voltis/modules/Queue/Scheduling/Types/ScheduleTimer";

/** One timer a `ScheduleRunner` armed through the recording starter. */
export type RecordedScheduleTimer = {
    /** How long the runner asked to wait. */
    readonly delayMs: number;

    /** Calls the runner's callback, as the timer expiring would. */
    readonly fire: () => void;

    /** Whether the runner has cancelled it. */
    readonly isCancelled: () => boolean;
};

export type RecordingScheduleTimersOptions = {
    /**
     * The call to `startTimer`, counting from 1, that throws, as a starter
     * that cannot arm a timer would. Every call arms when absent.
     */
    readonly refusesCall?: number;

    /** How long `fireLatest()` waits for the next timer before it fails; three seconds when absent. */
    readonly fireCeilingMs?: number;
};

/**
 * A `ScheduleRunner`'s timer seam, driven by the test: it records every
 * timer the runner asks for and arms none, so a timer fires only when the
 * test fires it, and a suite drives a runner's fires without waiting on a
 * wall clock.
 *
 * A fire claims its run and then arms the entry's next run, whether the
 * claim was won, lost or failed, so `fireLatest()` waits for that new
 * timer, the sign that the fire's claim has settled, and fails naming the
 * wait when none comes.
 */
export class RecordingScheduleTimers
{
    public static readonly displayName: string = "RecordingScheduleTimers";

    /** How long `fireLatest()` waits for the next timer when not told otherwise. */
    public static readonly DEFAULT_FIRE_CEILING_MS: number = 3_000;

    private readonly recordedTimers: RecordedScheduleTimer[] = [];

    private startCallCount: number = 0;

    public constructor(private readonly options: RecordingScheduleTimersOptions = {}) {}

    /** The starter to hand the runner as its `startTimer`. */
    public readonly startTimer: ScheduleTimerStarter = (delayMs, onDue): ScheduleTimer =>
    {
        this.startCallCount += 1;

        if (this.startCallCount === this.options.refusesCall)
        {
            throw new RangeError(`No timer could be armed for ${delayMs}ms.`);
        }

        let isCancelled = false;

        this.recordedTimers.push({
            delayMs: delayMs,
            fire: onDue,
            isCancelled: () => isCancelled,
        });

        return {
            cancel: () =>
            {
                isCancelled = true;
            },
        };
    };

    /** Every timer armed so far, in the order the runner armed them. */
    public get armed(): readonly RecordedScheduleTimer[]
    {
        return this.recordedTimers;
    }

    public get armedCount(): number
    {
        return this.recordedTimers.length;
    }

    /** The timer armed last; fails when the runner has armed none. */
    public latest(): RecordedScheduleTimer
    {
        const latestTimer = this.recordedTimers.at(-1);

        if (latestTimer === undefined)
        {
            throw new Error("The runner has armed no timer, so there is nothing to fire.");
        }

        return latestTimer;
    }

    /** Fires the latest timer, and resolves with the timer the runner arms once the fire's claim has settled. */
    public async fireLatest(): Promise<RecordedScheduleTimer>
    {
        const armedBeforeFire = this.recordedTimers.length;
        const ceilingMs = this.options.fireCeilingMs ?? RecordingScheduleTimers.DEFAULT_FIRE_CEILING_MS;
        const deadline = performance.now() + ceilingMs;

        this.latest().fire();

        while (this.recordedTimers.length === armedBeforeFire)
        {
            if (performance.now() >= deadline)
            {
                throw new Error(
                    `The runner armed no next timer within ${ceilingMs}ms of the fire, so its claim never settled.`
                );
            }

            await Bun.sleep(5);
        }

        return this.latest();
    }
}
