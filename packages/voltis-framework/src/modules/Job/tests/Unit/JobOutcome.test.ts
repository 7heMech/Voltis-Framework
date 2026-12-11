import { describe, expect, test } from "bun:test";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { InvalidJobOutcomeError } from "#voltis/modules/Job/Errors/InvalidJobOutcomeError";
import { JobOutcome } from "#voltis/modules/Job/JobOutcome";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `JobOutcome` is what a `JobExceptionHandler.render()` returns to
 * decide what happens to a job after a failed attempt: try again, fail
 * now, or discard it. A retry may name its own wait, which must be a
 * `Duration` of a fixed length, a whole number of milliseconds that is
 * not negative. A wait that is not one is refused by `retry()` itself,
 * with `InvalidJobOutcomeError`, in the handler's own code.
 */

const NOT_A_DURATION = "Invalid job outcome: a retry's wait must be a Duration.";

const NO_FIXED_LENGTH = "Invalid job outcome: a retry's wait must have a fixed length, so not months or years.";

const NOT_WHOLE_MILLISECONDS = "Invalid job outcome: a retry's wait must be a non-negative, whole number of milliseconds.";

/**
 * A Duration as another bundle copy's class looks here, judged only by
 * the two methods `retry()` reads.
 */
function foreignDuration(milliseconds: number, hasCalendarUnits: boolean = false): Duration
{
    const lookAlike = {
        hasCalendarUnits: function(): boolean
        {
            return hasCalendarUnits;
        },
        toMilliseconds: function(): number
        {
            return milliseconds;
        },
    };

    return lookAlike as unknown as Duration;
}

/** The refusal `work` throws, which must be `InvalidJobOutcomeError` with its code and `expectedMessage`. */
function expectRefusal(work: () => unknown, expectedMessage: string): void
{
    const refusal = FailureCapture.thrown(work, InvalidJobOutcomeError);

    expect(refusal.code).toBe("job-outcome-invalid");
    expect(refusal.message).toBe(expectedMessage);
}

describe("JobOutcome — the three decisions", () =>
{
    test("retry() with no wait leaves the wait to the job's backoff", () =>
    {
        const outcome = JobOutcome.retry();

        expect(outcome.kind).toBe("retry");
        expect(outcome.retryAfter).toBeNull();
    });

    test("retry(undefined) is the same as retry() with no wait", () =>
    {
        expect(JobOutcome.retry(undefined).retryAfter).toBeNull();
    });

    test("retry(after) carries the very wait it was given", () =>
    {
        const wait = Duration.ofMinutes(10);
        const outcome = JobOutcome.retry(wait);

        expect(outcome.kind).toBe("retry");
        expect(outcome.retryAfter).toBe(wait);
    });

    test("fail() fails the job now, and drop() discards it, neither carrying a wait", () =>
    {
        expect(JobOutcome.fail()).toMatchObject({ kind: "fail", retryAfter: null });
        expect(JobOutcome.drop()).toMatchObject({ kind: "drop", retryAfter: null });
    });

    test("each call builds its own outcome", () =>
    {
        expect(JobOutcome.fail()).not.toBe(JobOutcome.fail());
        expect(JobOutcome.retry()).not.toBe(JobOutcome.retry());
    });
});

describe("JobOutcome.retry() — the waits it allows", () =>
{
    test("a wait of zero retries at once, negative zero included", () =>
    {
        expect(JobOutcome.retry(Duration.ZERO).retryAfter?.toMilliseconds()).toBe(0);
        expect(JobOutcome.retry(Duration.ofMilliseconds(-0)).kind).toBe("retry");
        expect(JobOutcome.retry(Duration.of({ days: 0, months: 0 })).kind).toBe("retry");
    });

    test("weeks and days have a fixed length, so a long wait in them is allowed", () =>
    {
        expect(JobOutcome.retry(Duration.ofWeeks(520)).retryAfter?.toMilliseconds()).toBe(520 * 7 * 86_400_000);
    });

    test("the longest whole number of milliseconds a double holds exactly is allowed", () =>
    {
        expect(JobOutcome.retry(Duration.ofMilliseconds(Number.MAX_SAFE_INTEGER)).kind).toBe("retry");
    });

    test("a Duration from another bundle copy is judged by its shape, so it is allowed", () =>
    {
        const wait = foreignDuration(30_000);

        expect(wait instanceof Duration).toBe(false);
        expect(JobOutcome.retry(wait).retryAfter).toBe(wait);
    });
});

describe("JobOutcome.retry() — every wait it refuses, each with its own message", () =>
{
    const NOT_DURATIONS: readonly (readonly [string, unknown])[] = [
        ["null", null],
        ["a number of milliseconds", 30_000],
        ["ISO 8601 text", "PT30S"],
        ["a plain object", {}],
        ["an object with only hasCalendarUnits()", { hasCalendarUnits: () => false }],
        ["an object with only toMilliseconds()", { toMilliseconds: () => 1_000 }],
        ["a method name holding a value rather than a method", { hasCalendarUnits: false, toMilliseconds: 1_000 }],
    ];

    for (const [label, notADuration] of NOT_DURATIONS)
    {
        test(`${label} is refused, as not a Duration`, () =>
        {
            expectRefusal(() => JobOutcome.retry(notADuration as Duration), NOT_A_DURATION);
        });
    }

    test("a wait in months or years is refused, having no fixed length", () =>
    {
        for (const calendarWait of [Duration.ofMonths(1), Duration.ofYears(1), Duration.of({ days: 1, months: 1 }), foreignDuration(0, true)])
        {
            expectRefusal(() => JobOutcome.retry(calendarWait), NO_FIXED_LENGTH);
        }
    });

    const NOT_WHOLE: readonly (readonly [string, Duration])[] = [
        ["a negative wait", Duration.ofSeconds(-1)],
        ["a negative millisecond", Duration.ofMilliseconds(-1)],
        ["a fraction of a millisecond", Duration.ofMilliseconds(0.5)],
        ["a wait past 2^53 milliseconds", Duration.ofMilliseconds(2 ** 53)],
        ["the largest double as milliseconds", Duration.ofMilliseconds(Number.MAX_VALUE)],
        ["a look-alike whose length is NaN", foreignDuration(Number.NaN)],
        ["a look-alike whose length is Infinity", foreignDuration(Number.POSITIVE_INFINITY)],
    ];

    for (const [label, wait] of NOT_WHOLE)
    {
        test(`${label} is refused, as not a non-negative whole number of milliseconds`, () =>
        {
            expectRefusal(() => JobOutcome.retry(wait), NOT_WHOLE_MILLISECONDS);
        });
    }
});
