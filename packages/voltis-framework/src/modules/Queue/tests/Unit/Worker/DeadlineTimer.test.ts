import { afterEach, describe, expect, test } from "bun:test";

import { DeadlineTimer } from "#voltis/modules/Queue/Worker/DeadlineTimer";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { waitUntil } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { TimerRecorder } from "#voltis/modules/Testing/Internal/Timers/TimerRecorder";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * `DeadlineTimer` waits longer than one `setTimeout` can. Past the timer
 * ceiling (2^31 - 1 ms, about 24.8 days) Bun fires a `setTimeout` after
 * about 1ms instead, and a lease thread's deadline, a job's timeout plus
 * a grace period, can run past it: armed in one `setTimeout`, it killed
 * the worker as the job started. So the timer arms its wait in steps,
 * none longer than the ceiling, each armed again for what is left, and
 * expires only once the last one fires. The schedule runner waits for a
 * monthly entry's next run through it too.
 *
 * The steps are seen through `TimerRecorder`, which records every
 * `setTimeout` the timer arms and arms each one for real, a ceiling-long
 * step shortened to a millisecond so a case sees it fire. A few cases arm
 * real timers to show what the recorder cannot: when a real wait ends.
 */

const CEILING_MS = PromiseSettlement.MAX_WINDOW_MS;

let installedRecorder: TimerRecorder | null = null;
const timersToCancel: DeadlineTimer[] = [];

/** Records every `setTimeout` from now until the case ends, arming the delays in `shortenedDelays` shorter. */
function recordTimers(shortenedDelays: ReadonlyMap<number, number> = new Map()): TimerRecorder
{
    installedRecorder = TimerRecorder.install({ shortenedDelays: shortenedDelays });

    return installedRecorder;
}

/** The delay each step asked for, in the order the steps were armed. */
function stepDelays(recorder: TimerRecorder): readonly number[]
{
    return recorder.timersArmed().map((timer) => timer.requestedDelayMs);
}

/**
 * Counts a timer's expiries, and resolves `firstExpiry` at the first one
 * with the delays of every step armed by then, so a case sees whether the
 * timer expired only after its last step.
 */
class ExpiryCounter
{
    private readonly firstExpiryResolvers: PromiseWithResolvers<readonly number[]> = Promise.withResolvers();
    private expiryCount: number = 0;

    public constructor(private readonly recorder: TimerRecorder | null) {}

    public get expiries(): number
    {
        return this.expiryCount;
    }

    public get firstExpiry(): Promise<readonly number[]>
    {
        return this.firstExpiryResolvers.promise;
    }

    public readonly recordExpiry = (): void =>
    {
        this.expiryCount += 1;
        this.firstExpiryResolvers.resolve(this.recorder === null ? [] : [...stepDelays(this.recorder)]);
    };
}

/** Starts a timer the case's teardown cancels, so no real step outlives the case. */
function startTimer(delayMs: number, onExpired: () => void): DeadlineTimer
{
    const timer = DeadlineTimer.start(delayMs, onExpired);

    timersToCancel.push(timer);

    return timer;
}

afterEach(() =>
{
    for (const timer of timersToCancel)
    {
        timer.cancel();
    }

    timersToCancel.length = 0;
    installedRecorder?.restore();
    installedRecorder = null;
});

describe("DeadlineTimer.start() arms its wait in steps no longer than one timer can wait", () =>
{
    test("a delay past the ceiling arms the ceiling first, then the rest, and expires once, only after the last step", async () =>
    {
        const recorder = recordTimers(new Map([[CEILING_MS, 1], [30_000, 1]]));
        const counter = new ExpiryCounter(recorder);

        startTimer(CEILING_MS + 30_000, counter.recordExpiry);

        expect(stepDelays(recorder)).toEqual([CEILING_MS]);
        expect(await counter.firstExpiry).toEqual([CEILING_MS, 30_000]);
        expect(counter.expiries).toBe(1);
        // Nothing is armed after the last step, so nothing can expire again.
        expect(stepDelays(recorder)).toEqual([CEILING_MS, 30_000]);
    });

    test("several ceilings arm one full step each, then the remainder", async () =>
    {
        const recorder = recordTimers(new Map([[CEILING_MS, 1]]));
        const counter = new ExpiryCounter(recorder);

        startTimer(3 * CEILING_MS + 5, counter.recordExpiry);

        expect(await counter.firstExpiry).toEqual([CEILING_MS, CEILING_MS, CEILING_MS, 5]);
        expect(counter.expiries).toBe(1);
    });

    test("exactly the ceiling is one step, since one timer can wait that long", async () =>
    {
        const recorder = recordTimers(new Map([[CEILING_MS, 1]]));
        const counter = new ExpiryCounter(recorder);

        startTimer(CEILING_MS, counter.recordExpiry);

        expect(await counter.firstExpiry).toEqual([CEILING_MS]);
    });

    test("one millisecond past the ceiling is two steps: the ceiling, then the millisecond", async () =>
    {
        const recorder = recordTimers(new Map([[CEILING_MS, 1]]));
        const counter = new ExpiryCounter(recorder);

        startTimer(CEILING_MS + 1, counter.recordExpiry);

        expect(await counter.firstExpiry).toEqual([CEILING_MS, 1]);
    });

    test("a delay of zero is one step of zero, and expires once", async () =>
    {
        const recorder = recordTimers();
        const counter = new ExpiryCounter(recorder);

        startTimer(0, counter.recordExpiry);

        expect(await counter.firstExpiry).toEqual([0]);
        expect(counter.expiries).toBe(1);
    });

    test("negative zero is taken as zero: one step, then one expiry", async () =>
    {
        const recorder = recordTimers();
        const counter = new ExpiryCounter(recorder);

        startTimer(-0, counter.recordExpiry);

        const steps = await counter.firstExpiry;

        expect(steps).toHaveLength(1);
        expect(Math.abs(steps[0] ?? Number.NaN)).toBe(0);
        expect(counter.expiries).toBe(1);
    });

    test("the largest safe integer is accepted, and its first step is a full ceiling", () =>
    {
        const recorder = recordTimers();

        startTimer(Number.MAX_SAFE_INTEGER, () => undefined);

        expect(stepDelays(recorder)).toEqual([CEILING_MS]);
    });
});

describe("a real wait ends no earlier than asked", () =>
{
    test("a short delay, armed for real, expires no earlier than it", async () =>
    {
        const counter = new ExpiryCounter(null);
        const startedAtMs = performance.now();

        startTimer(80, counter.recordExpiry);
        await counter.firstExpiry;

        // A millisecond's allowance for the runtime rounding its timer's
        // start to a whole millisecond.
        expect(performance.now() - startedAtMs).toBeGreaterThanOrEqual(79);
        expect(counter.expiries).toBe(1);
    });

    test("regression: a delay past the ceiling, armed for real, does not expire at once", async () =>
    {
        const counter = new ExpiryCounter(null);

        startTimer(CEILING_MS + 30_000, counter.recordExpiry);

        // Armed in one timer, this fired after about a millisecond. Proving
        // that something does not happen takes a wait, so the case waits
        // fifty times that.
        await Bun.sleep(50);

        expect(counter.expiries).toBe(0);
    });
});

describe("DeadlineTimer.cancel()", () =>
{
    test("a cancel between steps clears the step then armed, so the timer never expires, and a second cancel does nothing", async () =>
    {
        const recorder = recordTimers(new Map([[CEILING_MS, 1]]));
        const counter = new ExpiryCounter(recorder);
        const timer = startTimer(CEILING_MS + 30_000, counter.recordExpiry);

        await waitUntil(() => recorder.timersArmed().length === 2, "the timer arms its second step");
        timer.cancel();

        const [firstStep, secondStep] = recorder.timersArmed();

        expect(firstStep?.isCleared()).toBe(false);
        expect(secondStep?.isCleared()).toBe(true);

        timer.cancel();

        expect(stepDelays(recorder)).toEqual([CEILING_MS, 30_000]);
        expect(counter.expiries).toBe(0);
    });

    test("a cancel before the first step fires clears it", () =>
    {
        const recorder = recordTimers();
        const counter = new ExpiryCounter(recorder);
        const timer = startTimer(60_000, counter.recordExpiry);

        timer.cancel();

        expect(recorder.timersArmed()[0]?.isCleared()).toBe(true);
        expect(counter.expiries).toBe(0);
    });

    test("a cancel after the timer expired clears nothing and arms nothing", async () =>
    {
        const recorder = recordTimers();
        const counter = new ExpiryCounter(recorder);
        const timer = startTimer(0, counter.recordExpiry);

        await counter.firstExpiry;
        timer.cancel();

        expect(recorder.timersArmed().map((step) => step.isCleared())).toEqual([false]);
        expect(counter.expiries).toBe(1);
    });
});

describe("DeadlineTimer.allowProcessToEnd()", () =>
{
    test("a timer holds the process open at every step until it is told otherwise", async () =>
    {
        const recorder = recordTimers(new Map([[CEILING_MS, 1]]));

        startTimer(CEILING_MS + 30_000, () => undefined);
        await waitUntil(() => recorder.timersArmed().length === 2, "the timer arms its second step");

        expect(recorder.timersArmed()[1]?.handle.hasRef()).toBe(true);
    });

    test("lets go of the step already armed and of every step armed after it, and returns the timer", async () =>
    {
        const recorder = recordTimers(new Map([[CEILING_MS, 1]]));
        const timer = startTimer(CEILING_MS + 30_000, () => undefined);

        expect(timer.allowProcessToEnd()).toBe(timer);
        expect(recorder.timersArmed()[0]?.handle.hasRef()).toBe(false);

        await waitUntil(() => recorder.timersArmed().length === 2, "the timer arms its second step");

        expect(recorder.timersArmed()[1]?.handle.hasRef()).toBe(false);
    });

    test("called once the timer has expired, it does nothing and does not throw", async () =>
    {
        const recorder = recordTimers();
        const counter = new ExpiryCounter(recorder);
        const timer = startTimer(0, counter.recordExpiry);

        await counter.firstExpiry;

        expect(timer.allowProcessToEnd()).toBe(timer);
        expect(stepDelays(recorder)).toEqual([0]);
    });
});

describe("DeadlineTimer.start() refuses a delay that is not a whole number of milliseconds from 0 to the largest safe integer", () =>
{
    test.each([
        ["a negative delay", -1],
        ["a fraction of a millisecond", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["-Infinity", Number.NEGATIVE_INFINITY],
        ["2^53, the first integer past the safe range", 2 ** 53],
    ])("%s is refused with a RangeError naming the value, and nothing is armed or called", (_, delayMs) =>
    {
        const recorder = recordTimers();
        const counter = new ExpiryCounter(recorder);
        const refusal = FailureCapture.thrown(() => DeadlineTimer.start(delayMs, counter.recordExpiry), RangeError);

        expect(refusal.message).toBe(
            `A deadline timer's delay must be a whole number of milliseconds, at least 0, got ${delayMs}.`
        );
        expect(recorder.timersArmed()).toEqual([]);
        expect(counter.expiries).toBe(0);
    });

    test("a numeric string forced past the types is refused, never coerced to a number as setTimeout would", () =>
    {
        const recorder = recordTimers();

        const refusal = FailureCapture.thrown(
            // @ts-expect-error -- a string delay is what the check exists to refuse at runtime.
            () => DeadlineTimer.start("100", () => undefined),
            RangeError
        );

        expect(refusal.message).toContain("got 100.");
        expect(recorder.timersArmed()).toEqual([]);
    });
});
