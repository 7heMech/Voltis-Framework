/** One timer armed through `setTimeout` while a recorder was installed. */
export type RecordedTimer = {
    /** The delay the code asked for, in milliseconds. */
    readonly requestedDelayMs: number;

    /** The delay the timer was armed with: the one asked for, unless the recorder was told to shorten it. */
    readonly armedDelayMs: number;

    /** The handle `setTimeout` gave back, which the code holds. */
    readonly handle: ReturnType<typeof setTimeout>;

    /** Whether `clearTimeout()` has been called with this timer's handle. */
    readonly isCleared: () => boolean;

    /** Whether the timer's callback has run. */
    readonly hasFired: () => boolean;
};

/** How a recorder arms the timers it records. */
export type TimerRecorderOptions = {
    /**
     * Delays to arm a timer with in place of the one asked for, keyed by
     * the delay asked for: a minute-long timer armed for five
     * milliseconds lets a suite see it fire without waiting the minute.
     */
    readonly shortenedDelays?: ReadonlyMap<number, number>;
};

/**
 * Records every timer armed through the global `setTimeout`, and every
 * `clearTimeout()`, from `install()` until `restore()`, so a suite can
 * see how many timers code arms, with what delay, whether it lets go of
 * them (`unref()`), whether it clears them, and whether they fired. Each timer is armed for
 * real, with the delay asked for unless the recorder was told to arm it
 * with a shorter one, so the code under test behaves as it would.
 *
 * Only one recorder is installed at a time, and installing a second
 * before the first is restored fails loud, since restoring them out of
 * order would leave a wrapper in place. A suite restores it in a
 * `finally` or an `afterEach()`, so a failed case never leaves the
 * global wrapped for the next.
 */
export class TimerRecorder
{
    public static readonly displayName: string = "TimerRecorder";

    private static activeRecorder: TimerRecorder | null = null;

    private readonly originalSetTimeout: typeof globalThis.setTimeout = globalThis.setTimeout;
    private readonly originalClearTimeout: typeof globalThis.clearTimeout = globalThis.clearTimeout;
    private readonly recordedTimers: RecordedTimer[] = [];
    private readonly clearedHandles: Set<unknown> = new Set();
    private readonly shortenedDelays: ReadonlyMap<number, number>;
    private isRestored: boolean = false;

    private constructor(options: TimerRecorderOptions)
    {
        this.shortenedDelays = options.shortenedDelays ?? new Map();
    }

    /** Wraps the global `setTimeout` and `clearTimeout` until `restore()` is called. */
    public static install(options: TimerRecorderOptions = {}): TimerRecorder
    {
        if (TimerRecorder.activeRecorder !== null)
        {
            throw new Error("A TimerRecorder is already installed: restore it before installing another.");
        }

        const recorder = new TimerRecorder(options);

        recorder.wrapGlobals();
        TimerRecorder.activeRecorder = recorder;

        return recorder;
    }

    /** Puts the global `setTimeout` and `clearTimeout` back. Idempotent. */
    public restore(): void
    {
        if (this.isRestored)
        {
            return;
        }

        globalThis.setTimeout = this.originalSetTimeout;
        globalThis.clearTimeout = this.originalClearTimeout;
        this.isRestored = true;
        TimerRecorder.activeRecorder = null;
    }

    /** Every timer armed since `install()`, in the order they were armed. */
    public timersArmed(): readonly RecordedTimer[]
    {
        return this.recordedTimers;
    }

    /** The timers armed since `install()` that asked for `delayMs`. */
    public timersArmedFor(delayMs: number): readonly RecordedTimer[]
    {
        return this.recordedTimers.filter((timer) => timer.requestedDelayMs === delayMs);
    }

    private wrapGlobals(): void
    {
        const armRecordedTimer = this.armRecordedTimer.bind(this);
        const clearRecordedTimer = this.clearRecordedTimer.bind(this);

        // The wrappers take the (callback, delay, ...arguments) call shape
        // and pass everything through; the casts bridge the global's extra
        // overloads and properties.
        globalThis.setTimeout = armRecordedTimer as unknown as typeof globalThis.setTimeout;
        globalThis.clearTimeout = clearRecordedTimer as typeof globalThis.clearTimeout;
    }

    private armRecordedTimer(
        callback: (...callbackArguments: unknown[]) => void,
        delayMs?: number,
        ...callbackArguments: unknown[]
    ): ReturnType<typeof setTimeout>
    {
        const requestedDelayMs = delayMs ?? 0;
        const armedDelayMs = this.shortenedDelays.get(requestedDelayMs) ?? requestedDelayMs;
        let hasFired = false;

        const runCallback = (...firedArguments: unknown[]): void =>
        {
            hasFired = true;
            callback(...firedArguments);
        };

        const handle = this.originalSetTimeout(runCallback, armedDelayMs, ...callbackArguments);
        const clearedHandles = this.clearedHandles;

        this.recordedTimers.push({
            requestedDelayMs: requestedDelayMs,
            armedDelayMs: armedDelayMs,
            handle: handle,
            isCleared: () => clearedHandles.has(handle),
            hasFired: () => hasFired,
        });

        return handle;
    }

    private clearRecordedTimer(handle: Parameters<typeof globalThis.clearTimeout>[0]): void
    {
        this.clearedHandles.add(handle);
        this.originalClearTimeout(handle);
    }
}
