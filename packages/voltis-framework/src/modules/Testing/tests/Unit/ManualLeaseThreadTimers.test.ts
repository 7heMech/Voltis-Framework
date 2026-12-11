import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ManualLeaseThreadTimers } from "#voltis/modules/Testing/Internal/Queue/ManualLeaseThreadTimers";

/**
 * The clock the lease-thread suites run a thread on: nothing fires until
 * the test moves it on, and what is still armed can be read, which is how
 * a suite proves a thread holds no timer once a job's lease is let go. A
 * clock that fired out of order, or skipped a repeat, would make a thread
 * look right when it is not.
 */

describe("ManualLeaseThreadTimers", () =>
{
    test("nothing fires until the clock moves, and a timer fires once the clock reaches it, not before", () =>
    {
        const timers = new ManualLeaseThreadTimers();
        const fired: string[] = [];

        timers.once(100, () => fired.push("deadline"));
        timers.advance(99);

        expect(fired).toEqual([]);
        expect(timers.now()).toBe(99);

        timers.advance(1);

        expect(fired).toEqual(["deadline"]);
        expect(timers.active()).toEqual([]);
    });

    test("a repeating timer fires each time its interval passes, at its own time, until cancelled", () =>
    {
        const timers = new ManualLeaseThreadTimers();
        const firedAt: number[] = [];
        const renewal = timers.repeat(20, () => firedAt.push(timers.now()));

        timers.advance(65);

        expect(firedAt).toEqual([20, 40, 60]);

        renewal.cancel();
        timers.advance(100);

        expect(firedAt).toEqual([20, 40, 60]);
        expect(timers.active()).toEqual([]);
    });

    test("timers due within one move fire in the order they come due, the one armed first winning a tie", () =>
    {
        const timers = new ManualLeaseThreadTimers();
        const fired: string[] = [];

        timers.once(30, () => fired.push("late"));
        timers.repeat(10, () => fired.push(`tick@${timers.now()}`));
        timers.once(10, () => fired.push("early"));
        timers.advance(30);

        expect(fired).toEqual(["tick@10", "early", "tick@20", "late", "tick@30"]);
    });

    test("a timer a fired callback arms is armed from that moment, and one it cancels does not fire", () =>
    {
        const timers = new ManualLeaseThreadTimers();
        const fired: string[] = [];
        const cancelled = timers.once(50, () => fired.push("cancelled"));

        timers.once(10, () =>
        {
            cancelled.cancel();
            timers.once(15, () => fired.push(`armed-at-10-fired-at-${timers.now()}`));
        });
        timers.advance(60);

        expect(fired).toEqual(["armed-at-10-fired-at-25"]);
    });

    test("active() lists what is still armed, with its kind, period and next time; totalArmed counts every timer", () =>
    {
        const timers = new ManualLeaseThreadTimers();

        timers.repeat(20, () => {});
        timers.once(5, () => {}).cancel();
        timers.once(1_000, () => {});
        timers.advance(25);

        expect(timers.active()).toEqual([
            { kind: "repeat", periodMs: 20, nextAtMs: 40 },
            { kind: "once", periodMs: 1_000, nextAtMs: 1_000 },
        ]);
        expect(timers.totalArmed).toBe(3);
    });

    test("a delay of 0 fires at the next move, and a repeat of 0, which no system interval arms, is refused", () =>
    {
        const timers = new ManualLeaseThreadTimers();
        const fired: string[] = [];

        timers.once(0, () => fired.push("now"));
        timers.advance(0);

        expect(fired).toEqual(["now"]);
        expect(FailureCapture.thrown(() => timers.repeat(0, () => {}), RangeError).message).toContain("repeat timer of 0ms");
    });

    test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("a move or a delay of %p is refused, since no clock moves so", (value) =>
    {
        const timers = new ManualLeaseThreadTimers();

        expect(() => timers.advance(value)).toThrow(RangeError);
        expect(() => timers.once(value, () => {})).toThrow(RangeError);
    });
});
