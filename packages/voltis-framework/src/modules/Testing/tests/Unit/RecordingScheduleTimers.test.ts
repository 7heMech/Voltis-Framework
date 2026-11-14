import { describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RecordingScheduleTimers } from "@voltis/modules/Testing/Internal/Queue/RecordingScheduleTimers";

/**
 * The recording timer seam the scheduling suites drive a `ScheduleRunner`
 * through: it must arm nothing for real, keep what the runner asked for,
 * and let a test fire a timer and wait for the next one, so a runner's
 * fires are proved without waiting on a wall clock.
 */

describe("RecordingScheduleTimers", () =>
{
    test("records each timer's delay in the order armed, arms none for real, and fires only when the test fires it", () =>
    {
        const timers = new RecordingScheduleTimers();
        const fires: string[] = [];

        timers.startTimer(30_000, () => fires.push("first"));
        timers.startTimer(60_000, () => fires.push("second"));

        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([30_000, 60_000]);
        expect(timers.armedCount).toBe(2);
        expect(fires).toEqual([]);

        timers.latest().fire();

        expect(fires).toEqual(["second"]);
    });

    test("cancelling a timer marks it cancelled, and only that one", () =>
    {
        const timers = new RecordingScheduleTimers();
        const first = timers.startTimer(1_000, () => {});

        timers.startTimer(2_000, () => {});
        first.cancel();

        expect(timers.armed.map((timer) => timer.isCancelled())).toEqual([true, false]);
    });

    test("the call it is told to refuse throws, as a starter that cannot arm would, and the calls around it arm", () =>
    {
        const timers = new RecordingScheduleTimers({ refusesCall: 2 });

        timers.startTimer(1_000, () => {});

        const refusal = FailureCapture.thrown(() => timers.startTimer(2_000, () => {}), RangeError);

        timers.startTimer(3_000, () => {});

        expect(refusal.message).toBe("No timer could be armed for 2000ms.");
        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([1_000, 3_000]);
    });

    test("latest() with nothing armed fails, naming that there is nothing to fire", () =>
    {
        const failure = FailureCapture.thrown(() => new RecordingScheduleTimers().latest(), Error);

        expect(failure.message).toBe("The runner has armed no timer, so there is nothing to fire.");
    });

    test("fireLatest() resolves with the timer the fire's callback arms, once it is armed", async () =>
    {
        const timers = new RecordingScheduleTimers();

        timers.startTimer(30_000, () =>
        {
            // A runner arms its next run only once its claim has settled.
            void Bun.sleep(20).then(() => timers.startTimer(60_000, () => {}));
        });

        const next = await timers.fireLatest();

        expect(next.delayMs).toBe(60_000);
        expect(timers.armedCount).toBe(2);
    });

    test("fireLatest() fails at its ceiling when the fire arms nothing, so a claim that never settles fails its case", async () =>
    {
        const timers = new RecordingScheduleTimers({ fireCeilingMs: 50 });

        timers.startTimer(30_000, () => {});

        const failure = await FailureCapture.rejection(async () => await timers.fireLatest(), Error);

        expect(failure.message).toBe("The runner armed no next timer within 50ms of the fire, so its claim never settled.");
    });
});
