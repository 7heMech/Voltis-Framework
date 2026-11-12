import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { ScheduleOccurrences } from "@voltis/modules/Queue/Scheduling/ScheduleOccurrences";

/**
 * `ScheduleOccurrences`, when one schedule entry comes due: a cron
 * expression read in a time zone, through Bun's cron parser, which only
 * answers forwards. `nextAfter()` is the parser's own answer; the most
 * recent occurrence, `latestAtOrBefore()`, is found by halving the span
 * back to the look-back limit, which is what a worker claims when it
 * starts, or when a timer fires late. A wrong answer there queues a run
 * that never came due, or misses one that did, so it is checked against
 * a plain walk forwards from a time before it, at instants drawn from a
 * seeded generator, for a dense expression and a sparse one.
 *
 * Daylight-saving rules come from the parser: a time a spring change
 * skips runs once, moved on by the gap; a time an autumn change repeats
 * runs once, the first time; an every-few-minutes entry carries on
 * through both.
 */

const DAY_MS = 86_400_000;

/** Tuesday 10 November 2026, 12:00 UTC: the centre the random instants are drawn around. */
const CENTRE_MS = Date.UTC(2026, 10, 10, 12);

/** The seed the random instants are drawn from, so a failure can be run again exactly. */
const RANDOM_INSTANT_SEED = 20_261_110;

/** `Bun.cron.parse`, as a stand-in replaces it. */
type CronParser = (expression: string, from: number, options: { readonly tz: string }) => Date | null;

/**
 * A seeded generator of numbers in [0, 1), mulberry32, so every run
 * draws the same instants and a disagreement can be reproduced.
 */
class SeededRandom
{
    private state: number;

    public constructor(seed: number)
    {
        this.state = seed >>> 0;
    }

    public next(): number
    {
        this.state = (this.state + 0x6D2B79F5) >>> 0;

        let mixed = this.state;

        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    }
}

/** An instant from ISO text. */
function at(iso: string): Instant
{
    return Instant.fromIso(iso);
}

/** An instant as ISO text in UTC, or `null`. */
function isoOf(instant: Instant | null): string | null
{
    return instant === null ? null : instant.toIso({ precision: "milliseconds" });
}

/** The first `count` occurrences after `from`, as ISO text in UTC. */
function occurrencesAfter(occurrences: ScheduleOccurrences, from: Instant, count: number): readonly string[]
{
    const found: string[] = [];
    let after = from;

    for (let index = 0; index < count; index += 1)
    {
        const next = occurrences.nextAfter(after);

        if (next === null)
        {
            break;
        }

        found.push(isoOf(next) as string);
        after = next;
    }

    return found;
}

/**
 * The most recent occurrence at or before `atMs`, found by walking
 * forwards from `windowMs` before it: the plain answer the halving
 * search must agree with. `windowMs` must be longer than the widest gap
 * between two occurrences.
 */
function latestByWalkingForwards(occurrences: ScheduleOccurrences, atMs: number, windowMs: number): number | null
{
    let current = occurrences.nextAfter(Instant.fromEpochMilliseconds(atMs - windowMs));
    let latest: number | null = null;

    while (current !== null && current.toEpochMilliseconds() <= atMs)
    {
        latest = current.toEpochMilliseconds();
        current = occurrences.nextAfter(current);
    }

    return latest;
}

/**
 * The instants, drawn from `random` within `spreadMs` around the centre,
 * at which the halving search and the walk forwards disagree.
 */
function disagreementsAt(
    occurrences: ScheduleOccurrences,
    random: SeededRandom,
    instantCount: number,
    spreadMs: number,
    windowMs: number
): readonly string[]
{
    const disagreements: string[] = [];

    for (let index = 0; index < instantCount; index += 1)
    {
        const atMs = Math.floor(CENTRE_MS + (random.next() - 0.5) * spreadMs);
        const found = occurrences.latestAtOrBefore(Instant.fromEpochMilliseconds(atMs))?.toEpochMilliseconds() ?? null;
        const walked = latestByWalkingForwards(occurrences, atMs, windowMs);

        if (found !== walked)
        {
            disagreements.push(`at ${atMs}: found ${found}, walked ${walked}`);
        }
    }

    return disagreements;
}

/** Replaces Bun's cron parser with `parser` until the case's end. */
function replaceCronParser(parser: CronParser): void
{
    spyOn(Bun.cron as unknown as { parse: CronParser }, "parse").mockImplementation(parser);
}

afterEach(() =>
{
    (Bun.cron as unknown as { parse: { mockRestore?: () => void } }).parse.mockRestore?.();
});

describe("latestAtOrBefore() agrees with a walk forwards", () =>
{
    test("for an entry due every minute, in London, at 4,500 random instants over 400 days, both clock changes among them", () =>
    {
        const occurrences = new ScheduleOccurrences("* * * * *", "Europe/London");

        expect(disagreementsAt(occurrences, new SeededRandom(RANDOM_INSTANT_SEED), 4_500, 400 * DAY_MS, 2 * 60_000)).toEqual([]);
    });

    // A yearly entry makes each search far costlier than a dense one, so
    // its 4,500 instants are drawn in three batches, each a case well
    // under the slow-test threshold, each from a seed of its own.
    test.each([1, 2, 3])("for an entry due once a year, in New York, at 1,500 random instants over twenty years (batch %d of 3)", (batch) =>
    {
        const occurrences = new ScheduleOccurrences("0 9 1 1 *", "America/New_York");
        const random = new SeededRandom(RANDOM_INSTANT_SEED + batch);

        expect(disagreementsAt(occurrences, random, 1_500, 20 * 365 * DAY_MS, 367 * DAY_MS)).toEqual([]);
    });

    test("an instant exactly on an occurrence is that occurrence: the most recent run is at or before, inclusive", () =>
    {
        const daily = new ScheduleOccurrences("0 9 * * *", "UTC");

        expect(isoOf(daily.latestAtOrBefore(at("2026-11-09T09:00:00.000Z")))).toBe("2026-11-09T09:00:00.000Z");
    });

    test("one millisecond before an occurrence finds the one before it", () =>
    {
        const daily = new ScheduleOccurrences("0 9 * * *", "UTC");

        expect(isoOf(daily.latestAtOrBefore(at("2026-11-09T08:59:59.999Z")))).toBe("2026-11-08T09:00:00.000Z");
    });

    test("the search asks the parser about forty times, however sparse the expression, rather than walking every occurrence", () =>
    {
        const parseSpy = spyOn(Bun.cron as unknown as { parse: CronParser }, "parse");
        const stepLimit = Math.ceil(Math.log2(ScheduleOccurrences.LOOK_BACK_LIMIT_MS)) + 2;

        new ScheduleOccurrences("* * * * *", "UTC").latestAtOrBefore(at("2026-11-10T12:00:30.000Z"));

        const callsForDense = parseSpy.mock.calls.length;

        new ScheduleOccurrences("0 0 29 2 *", "UTC").latestAtOrBefore(at("2026-11-10T12:00:30.000Z"));

        const callsForSparse = parseSpy.mock.calls.length - callsForDense;

        expect(callsForDense).toBeLessThanOrEqual(stepLimit);
        expect(callsForSparse).toBeLessThanOrEqual(stepLimit);
    });
});

describe("nextAfter(): the occurrence strictly after an instant", () =>
{
    test("an instant exactly on an occurrence gives the next one, never the same one again", () =>
    {
        const daily = new ScheduleOccurrences("0 9 * * *", "UTC");

        expect(isoOf(daily.nextAfter(at("2026-11-09T09:00:00.000Z")))).toBe("2026-11-10T09:00:00.000Z");
    });

    test("one millisecond before an occurrence gives that occurrence", () =>
    {
        const daily = new ScheduleOccurrences("0 9 * * *", "UTC");

        expect(isoOf(daily.nextAfter(at("2026-11-09T08:59:59.999Z")))).toBe("2026-11-09T09:00:00.000Z");
    });

    test("an occurrence is always on a whole minute, whatever the millisecond it is asked from", () =>
    {
        const everyMinute = new ScheduleOccurrences("* * * * *", "UTC");

        expect(isoOf(everyMinute.nextAfter(at("2026-11-09T09:00:00.001Z")))).toBe("2026-11-09T09:01:00.000Z");
    });

    test("an expression that never comes due has no next occurrence and no most recent one", () =>
    {
        const thirtiethOfFebruary = new ScheduleOccurrences("0 0 30 2 *", "UTC");

        expect(thirtiethOfFebruary.nextAfter(at("2026-11-10T12:00:00.000Z"))).toBeNull();
        expect(thirtiethOfFebruary.latestAtOrBefore(at("2026-11-10T12:00:00.000Z"))).toBeNull();
    });

    test("past the last occurrence before the latest time an instant holds, there is no next one", () =>
    {
        const daily = new ScheduleOccurrences("0 9 * * *", "UTC");
        const lastDay = Instant.fromEpochMilliseconds(Instant.LATEST.toEpochMilliseconds() - 3_600_000);

        expect(daily.nextAfter(lastDay)).toBeNull();
        expect(isoOf(daily.latestAtOrBefore(Instant.LATEST))).toBe("+275760-09-12T09:00:00.000Z");
    });

    test("a zone the parser does not know is refused with the parser's own error, never read in another zone", () =>
    {
        expect(() => new ScheduleOccurrences("0 9 * * *", "Mars/Olympus").nextAfter(at("2026-11-10T12:00:00.000Z")))
            .toThrow(TypeError);
    });
});

describe("daylight saving, through Bun's parser", () =>
{
    test("a time the spring change skips runs once that day, moved on by the gap: 01:30 in London runs at 02:30 summer time", () =>
    {
        // London's clocks go from 01:00 to 02:00 on 28 March 2027.
        const occurrences = new ScheduleOccurrences("30 1 * * *", "Europe/London");

        expect(occurrencesAfter(occurrences, at("2027-03-26T12:00:00.000Z"), 3)).toEqual([
            "2027-03-27T01:30:00.000Z",
            "2027-03-28T01:30:00.000Z",
            "2027-03-29T00:30:00.000Z",
        ]);
        expect(isoOf(occurrences.latestAtOrBefore(at("2027-03-28T05:00:00.000Z")))).toBe("2027-03-28T01:30:00.000Z");
    });

    test("the first minute of a spring gap runs at the minute the clocks reach, once", () =>
    {
        const occurrences = new ScheduleOccurrences("0 1 * * *", "Europe/London");

        expect(occurrencesAfter(occurrences, at("2027-03-27T12:00:00.000Z"), 2)).toEqual([
            "2027-03-28T01:00:00.000Z",
            "2027-03-29T00:00:00.000Z",
        ]);
    });

    test("a time the autumn change repeats runs once, the first time it comes, in summer time", () =>
    {
        // London's clocks go from 02:00 back to 01:00 on 25 October 2026,
        // so 01:30 comes at 00:30 UTC and again at 01:30 UTC.
        const occurrences = new ScheduleOccurrences("30 1 * * *", "Europe/London");

        expect(occurrencesAfter(occurrences, at("2026-10-23T12:00:00.000Z"), 3)).toEqual([
            "2026-10-24T00:30:00.000Z",
            "2026-10-25T00:30:00.000Z",
            "2026-10-26T01:30:00.000Z",
        ]);
        // After the second 01:30, the most recent run is still the first:
        // the repeated time never counts as a run of its own.
        expect(isoOf(occurrences.latestAtOrBefore(at("2026-10-25T01:45:00.000Z")))).toBe("2026-10-25T00:30:00.000Z");
    });

    test("an entry due every thirty minutes runs through the repeated autumn hour, both times round", () =>
    {
        const occurrences = new ScheduleOccurrences("*/30 * * * *", "Europe/London");

        expect(occurrencesAfter(occurrences, at("2026-10-24T23:20:00.000Z"), 7)).toEqual([
            "2026-10-24T23:30:00.000Z",
            "2026-10-25T00:00:00.000Z",
            "2026-10-25T00:30:00.000Z",
            "2026-10-25T01:00:00.000Z",
            "2026-10-25T01:30:00.000Z",
            "2026-10-25T02:00:00.000Z",
            "2026-10-25T02:30:00.000Z",
        ]);
    });

    test("an entry due every fifteen minutes runs on through the spring gap, every fifteen minutes of real time", () =>
    {
        const occurrences = new ScheduleOccurrences("*/15 * * * *", "Europe/London");

        expect(occurrencesAfter(occurrences, at("2027-03-28T00:40:00.000Z"), 6)).toEqual([
            "2027-03-28T00:45:00.000Z",
            "2027-03-28T01:00:00.000Z",
            "2027-03-28T01:15:00.000Z",
            "2027-03-28T01:30:00.000Z",
            "2027-03-28T01:45:00.000Z",
            "2027-03-28T02:00:00.000Z",
        ]);
    });

    test("in New York, 09:00 moves with the offset: 14:00 UTC in winter, 13:00 UTC from the spring change", () =>
    {
        const occurrences = new ScheduleOccurrences("0 9 * * *", "America/New_York");

        expect(occurrencesAfter(occurrences, at("2027-03-12T20:00:00.000Z"), 3)).toEqual([
            "2027-03-13T14:00:00.000Z",
            "2027-03-14T13:00:00.000Z",
            "2027-03-15T13:00:00.000Z",
        ]);
    });

    test("in New York, 09:00 moves back with the autumn change: 13:00 UTC, then 14:00 UTC", () =>
    {
        const occurrences = new ScheduleOccurrences("0 9 * * *", "America/New_York");

        expect(occurrencesAfter(occurrences, at("2026-10-30T20:00:00.000Z"), 3)).toEqual([
            "2026-10-31T13:00:00.000Z",
            "2026-11-01T14:00:00.000Z",
            "2026-11-02T14:00:00.000Z",
        ]);
    });

    test("a time New York's spring change skips runs at the hour after: 02:30 runs at 03:30 summer time", () =>
    {
        const occurrences = new ScheduleOccurrences("30 2 * * *", "America/New_York");

        expect(occurrencesAfter(occurrences, at("2027-03-12T12:00:00.000Z"), 3)).toEqual([
            "2027-03-13T07:30:00.000Z",
            "2027-03-14T07:30:00.000Z",
            "2027-03-15T06:30:00.000Z",
        ]);
    });
});

describe("zones whose offsets are not whole hours", () =>
{
    test("09:00 in Kolkata, five and a half hours ahead of UTC, is 03:30 UTC", () =>
    {
        const occurrences = new ScheduleOccurrences("0 9 * * *", "Asia/Kolkata");

        expect(occurrencesAfter(occurrences, at("2026-11-09T12:00:00.000Z"), 2)).toEqual([
            "2026-11-10T03:30:00.000Z",
            "2026-11-11T03:30:00.000Z",
        ]);
    });

    test("an hourly entry in Kolkata runs on the local hour, at half past each UTC hour", () =>
    {
        const occurrences = new ScheduleOccurrences("0 * * * *", "Asia/Kolkata");

        expect(occurrencesAfter(occurrences, at("2026-11-09T12:10:00.000Z"), 3)).toEqual([
            "2026-11-09T12:30:00.000Z",
            "2026-11-09T13:30:00.000Z",
            "2026-11-09T14:30:00.000Z",
        ]);
        expect(isoOf(occurrences.latestAtOrBefore(at("2026-11-09T12:10:00.000Z")))).toBe("2026-11-09T11:30:00.000Z");
    });

    test("09:00 in Kathmandu, five hours and forty-five minutes ahead, is 03:15 UTC", () =>
    {
        const occurrences = new ScheduleOccurrences("0 9 * * *", "Asia/Kathmandu");

        expect(occurrencesAfter(occurrences, at("2026-11-09T12:00:00.000Z"), 1)).toEqual(["2026-11-10T03:15:00.000Z"]);
    });
});

describe("the look-back limit", () =>
{
    test("the rarest expression, the 29th of February, is found eight years back, across 2100, which is no leap year", () =>
    {
        const leapDay = new ScheduleOccurrences("0 0 29 2 *", "UTC");

        expect(isoOf(leapDay.latestAtOrBefore(at("2104-02-28T12:00:00.000Z")))).toBe("2096-02-29T00:00:00.000Z");
    });

    test("nothing older than the limit is found, and something one millisecond inside it is", () =>
    {
        // A five-field expression always comes due again within eight
        // years, so the limit's edge is shown with a stand-in parser for an
        // expression that came due once, at `onlyOccurrenceMs`.
        const onlyOccurrenceMs = Date.UTC(2020, 0, 1, 9);

        replaceCronParser((_expression, fromMs) => fromMs < onlyOccurrenceMs ? new Date(onlyOccurrenceMs) : null);

        const occurrences = new ScheduleOccurrences("once only", "UTC");
        const atTheLimit = Instant.fromEpochMilliseconds(onlyOccurrenceMs + ScheduleOccurrences.LOOK_BACK_LIMIT_MS);
        const justInside = Instant.fromEpochMilliseconds(onlyOccurrenceMs + ScheduleOccurrences.LOOK_BACK_LIMIT_MS - 1);

        expect(occurrences.latestAtOrBefore(atTheLimit)).toBeNull();
        expect(occurrences.latestAtOrBefore(justInside)?.toEpochMilliseconds()).toBe(onlyOccurrenceMs);
    });

    // Regression: a look-back starting before the date range made Bun's
    // parser throw `Invalid date value` instead of the search answering.
    test("near the start of the date range, the look-back stops at Instant.EARLIEST rather than asking the parser about a time before it", () =>
    {
        const daily = new ScheduleOccurrences("0 9 * * *", "UTC");
        const twoYearsIn = Instant.fromEpochMilliseconds(Instant.EARLIEST.toEpochMilliseconds() + 2 * 366 * DAY_MS);

        const latest = daily.latestAtOrBefore(twoYearsIn);

        expect(latest).not.toBeNull();
        expect(latest!.toEpochMilliseconds()).toBeLessThanOrEqual(twoYearsIn.toEpochMilliseconds());
        expect(twoYearsIn.toEpochMilliseconds() - latest!.toEpochMilliseconds()).toBeLessThan(DAY_MS);
        expect(daily.latestAtOrBefore(Instant.EARLIEST)).toBeNull();
    });

    test("the limit is ten years of 366 days, longer than the widest gap a five-field expression can leave", () =>
    {
        expect(ScheduleOccurrences.LOOK_BACK_LIMIT_MS).toBe(10 * 366 * DAY_MS);
    });
});
