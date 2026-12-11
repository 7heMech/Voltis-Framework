import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { Weekday } from "#voltis/modules/DateTime/Types/Weekday";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { ScheduleDefinitionError } from "#voltis/modules/Queue/Errors/ScheduleDefinitionError";
import { ScheduleDraft } from "#voltis/modules/Queue/Scheduling/Internal/ScheduleDraft";
import { ScheduledJob } from "#voltis/modules/Queue/Scheduling/ScheduledJob";
import type { ScheduleEntry } from "#voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { QueueableWork } from "#voltis/modules/Queue/Types/QueueableWork";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `ScheduledJob`, the builder a module's `schedule()` hook finishes an
 * entry with: each frequency writes one five-field cron expression,
 * read in the entry's own zone or the application's `app.timezone`.
 * What an expression means is shown by the runs it gives, worked out
 * from a fixed instant, so a builder that wrote a plausible but wrong
 * expression fails here rather than at a run months later.
 *
 * Each entry is declared over a draft the way the queue's registry
 * makes one, and completed as the registry completes it at the end of
 * the boot. The refusals pinned here are the builders' own range
 * checks, all `invalid-time`; every other reason a schedule is refused
 * for is pinned, by the path that fires it, in
 * `Queue/tests/Integration/ScheduleDefinitionReasons.test.ts`.
 */

const DECLARED_BY = "modules/Reports/ReportsModule.ts";

/** Tuesday 10 November 2026, 12:00 UTC: Greenwich Mean Time in London. */
const NOW: Instant = Instant.fromIso("2026-11-10T12:00:00.000Z");

const APP_TIME_ZONE = "Europe/London";

const REPORT_WORK: QueueableWork = {
    kind: "job",
    classKey: "modules/Reports/Application/Jobs/CompileReportJob.ts#CompileReportJob",
    className: "CompileReportJob",
    encodedPayload: { audience: "board" },
    options: {
        connection: "database",
        queue: "default",
        delayMs: 0,
        maxAttempts: 3,
        timeoutMs: null,
        backoff: { kind: "fixed", everyMs: 1_000 },
        onLeaseLost: LeaseLost.Retry,
        runOnce: false,
    },
};

/** How a case finishes one entry, as a module's `schedule()` hook does. */
type EntryBuilding = (job: ScheduledJob) => unknown;

/** `Bun.cron.parse`, as the spy over it sees each call. */
type CronParseCall = readonly [expression: string, fromMs: number, options: { readonly tz?: string } | undefined];

/** The entry `build` declares, completed in `defaultTimeZone` as the registry completes it at boot. */
function declaredEntry(build: EntryBuilding, defaultTimeZone: string | null = APP_TIME_ZONE): ScheduleEntry
{
    const draft = new ScheduleDraft(REPORT_WORK, null, DECLARED_BY, () => true);

    build(new ScheduledJob(draft));

    return draft.toEntry(defaultTimeZone, NOW);
}

/** What declaring the entry `build` describes threw, which must be a `ScheduleDefinitionError`. */
function refusalOf(build: EntryBuilding): ScheduleDefinitionError
{
    return FailureCapture.thrown(() => declaredEntry(build), ScheduleDefinitionError);
}

/** The first `count` runs of `entry` after `from`, as ISO text in UTC. */
function runsOf(entry: ScheduleEntry, count: number, from: Instant = NOW): readonly string[]
{
    const runs: string[] = [];
    let after = from;

    for (let index = 0; index < count; index += 1)
    {
        const nextRun = entry.occurrences.nextAfter(after);

        if (nextRun === null)
        {
            break;
        }

        runs.push(nextRun.toIso({ precision: "milliseconds" }));
        after = nextRun;
    }

    return runs;
}

/** The cron expression `build` writes. */
function expressionOf(build: EntryBuilding): string
{
    return declaredEntry(build).occurrences.expression;
}

/** Pins a refusal to the builders' range check that wrote `phrase`. */
function expectInvalidTime(build: EntryBuilding, phrase: string): void
{
    const refusal = refusalOf(build);

    expect(refusal.reason).toBe("invalid-time");
    expect(refusal.declaredBy).toBe(DECLARED_BY);
    expect(refusal.message).toContain(`${DECLARED_BY} declared a schedule the queue refuses: for the entry of CompileReportJob, `);
    expect(refusal.message).toContain(phrase);
}

/** A list with a hole at index 1, as `[Weekday.Monday, , Weekday.Friday]` is written. */
function weekdaysWithAHole(): readonly Weekday[]
{
    const weekdays: Weekday[] = [];

    weekdays[0] = Weekday.Monday;
    weekdays[2] = Weekday.Friday;

    return weekdays;
}

afterEach(() =>
{
    // A spy left over Bun.cron.parse by a failed case must not reach the next.
    (Bun.cron as unknown as { parse: { mockRestore?: () => void } }).parse.mockRestore?.();
});

describe("each frequency writes the cron expression its name promises", () =>
{
    test.each([
        ["everyMinute()", (job: ScheduledJob) => job.everyMinute(), "* * * * *", ["2026-11-10T12:01:00.000Z", "2026-11-10T12:02:00.000Z"]],
        ["everyFiveMinutes()", (job: ScheduledJob) => job.everyFiveMinutes(), "*/5 * * * *", ["2026-11-10T12:05:00.000Z", "2026-11-10T12:10:00.000Z"]],
        ["everyTenMinutes()", (job: ScheduledJob) => job.everyTenMinutes(), "*/10 * * * *", ["2026-11-10T12:10:00.000Z", "2026-11-10T12:20:00.000Z"]],
        ["everyFifteenMinutes()", (job: ScheduledJob) => job.everyFifteenMinutes(), "*/15 * * * *", ["2026-11-10T12:15:00.000Z", "2026-11-10T12:30:00.000Z"]],
        ["everyThirtyMinutes()", (job: ScheduledJob) => job.everyThirtyMinutes(), "*/30 * * * *", ["2026-11-10T12:30:00.000Z", "2026-11-10T13:00:00.000Z"]],
        ["hourly()", (job: ScheduledJob) => job.hourly(), "0 * * * *", ["2026-11-10T13:00:00.000Z", "2026-11-10T14:00:00.000Z"]],
        ["hourlyAt(45)", (job: ScheduledJob) => job.hourlyAt(45), "45 * * * *", ["2026-11-10T12:45:00.000Z", "2026-11-10T13:45:00.000Z"]],
        ["daily()", (job: ScheduledJob) => job.daily(), "0 0 * * *", ["2026-11-11T00:00:00.000Z", "2026-11-12T00:00:00.000Z"]],
        ["dailyAt(\"09:05\")", (job: ScheduledJob) => job.dailyAt("09:05"), "5 9 * * *", ["2026-11-11T09:05:00.000Z", "2026-11-12T09:05:00.000Z"]],
        ["weeklyOn(Weekday.Thursday, \"08:00\")", (job: ScheduledJob) => job.weeklyOn(Weekday.Thursday, "08:00"), "0 8 * * 4", ["2026-11-12T08:00:00.000Z", "2026-11-19T08:00:00.000Z"]],
        ["monthlyOn(1, \"06:00\")", (job: ScheduledJob) => job.monthlyOn(1, "06:00"), "0 6 1 * *", ["2026-12-01T06:00:00.000Z", "2027-01-01T06:00:00.000Z"]],
        ["yearlyOn(3, 15, \"10:00\")", (job: ScheduledJob) => job.yearlyOn(3, 15, "10:00"), "0 10 15 3 *", ["2027-03-15T10:00:00.000Z", "2028-03-15T10:00:00.000Z"]],
        ["cron(\"30 8 * * 1\")", (job: ScheduledJob) => job.cron("30 8 * * 1"), "30 8 * * 1", ["2026-11-16T08:30:00.000Z", "2026-11-23T08:30:00.000Z"]],
    ] as const)("%s writes the expression it names, and its runs follow from it", (_label, build, expression, firstRuns) =>
    {
        const entry = declaredEntry(build);

        expect(entry.occurrences.expression).toBe(expression);
        expect(runsOf(entry, 2)).toEqual(firstRuns);
    });

    test("weekdays() runs at midnight from Monday to Friday, passing over the weekend", () =>
    {
        const entry = declaredEntry((job) => job.weekdays());

        expect(entry.occurrences.expression).toBe("0 0 * * 1-5");
        // Wednesday, Thursday, Friday, then Monday: 14 and 15 November are a weekend.
        expect(runsOf(entry, 4)).toEqual([
            "2026-11-11T00:00:00.000Z",
            "2026-11-12T00:00:00.000Z",
            "2026-11-13T00:00:00.000Z",
            "2026-11-16T00:00:00.000Z",
        ]);
    });

    test("weekdaysAt() runs at its time from Monday to Friday, the same day first when the time is still to come", () =>
    {
        const entry = declaredEntry((job) => job.weekdaysAt("17:30"));

        expect(entry.occurrences.expression).toBe("30 17 * * 1-5");
        expect(runsOf(entry, 5)).toEqual([
            "2026-11-10T17:30:00.000Z",
            "2026-11-11T17:30:00.000Z",
            "2026-11-12T17:30:00.000Z",
            "2026-11-13T17:30:00.000Z",
            "2026-11-16T17:30:00.000Z",
        ]);
    });

    test("a time of day is written without leading zeroes, as a cron expression writes its numbers", () =>
    {
        expect(expressionOf((job) => job.dailyAt("07:05"))).toBe("5 7 * * *");
        expect(expressionOf((job) => job.dailyAt("00:00"))).toBe("0 0 * * *");
        expect(expressionOf((job) => job.dailyAt("23:59"))).toBe("59 23 * * *");
    });

    test("dailyAt(\"00:00\") and daily() write the same expression, so the two are one entry under one task key", () =>
    {
        const atMidnight = declaredEntry((job) => job.dailyAt("00:00"));
        const daily = declaredEntry((job) => job.daily());

        expect(atMidnight.taskKey).toBe(daily.taskKey);
    });

    test("cron() keeps the expression as written, so the entry's record is named by what the module wrote", () =>
    {
        expect(expressionOf((job) => job.cron("0 9 * * MON"))).toBe("0 9 * * MON");
        expect(expressionOf((job) => job.cron("@daily"))).toBe("@daily");
    });

    test("a builder hands back the same entry, so a time zone can be given before or after the frequency", () =>
    {
        const draft = new ScheduleDraft(REPORT_WORK, null, DECLARED_BY, () => true);
        const builder = new ScheduledJob(draft);

        expect(builder.timezone("UTC")).toBe(builder);
        expect(builder.hourly()).toBe(builder);
        expect(draft.toEntry(APP_TIME_ZONE, NOW).occurrences.timeZone).toBe("UTC");
    });
});

describe("hourlyAt(): the minute past the hour, a whole number from 0 to 59", () =>
{
    test("the first and last minutes of the hour are allowed", () =>
    {
        expect(expressionOf((job) => job.hourlyAt(0))).toBe("0 * * * *");
        expect(expressionOf((job) => job.hourlyAt(59))).toBe("59 * * * *");
    });

    test("negative zero is minute 0, written as 0 rather than as '-0', which a cron parser would refuse", () =>
    {
        const negativeZero = declaredEntry((job) => job.hourlyAt(-0));

        expect(negativeZero.occurrences.expression).toBe("0 * * * *");
        expect(negativeZero.taskKey).toBe(declaredEntry((job) => job.hourlyAt(0)).taskKey);
    });

    test.each([
        ["-1, before the hour", -1],
        ["60, the next hour", 60],
        ["1.5, part of a minute", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["-Infinity", Number.NEGATIVE_INFINITY],
        ["2^53, past the safe integers", 2 ** 53],
        ["the string '5'", "5"],
    ] as const)("%s is refused, naming the minute's range", (_label, minute) =>
    {
        expectInvalidTime(
            (job) => job.hourlyAt(minute as unknown as number),
            "hourlyAt() takes the minute past the hour, a whole number from 0 to 59."
        );
    });
});

describe("a time of day is \"HH:MM\" on the 24-hour clock", () =>
{
    test.each([
        ["24:00, which is the next day's 00:00", "24:00"],
        ["9:00, without its leading zero", "9:00"],
        ["09:60, past the hour's last minute", "09:60"],
        ["09:00:00, with seconds", "09:00:00"],
        ["a leading space", " 09:00"],
        ["a trailing space", "09:00 "],
        ["a trailing newline", "09:00\n"],
        ["full-width digits", "０９:００"],
        ["Arabic-Indic digits", "٠٩:٠٠"],
        ["9am", "9am"],
        ["an empty string", ""],
        ["a NUL inside it", "09\x00:00"],
        ["the number 900", 900],
        ["null", null],
    ] as const)("dailyAt() refuses %s", (_label, time) =>
    {
        expectInvalidTime(
            (job) => job.dailyAt(time as unknown as string),
            "dailyAt() takes a time of day as \"HH:MM\" on the 24-hour clock, from \"00:00\" to \"23:59\"."
        );
    });

    test.each([
        ["weekdaysAt()", (job: ScheduledJob) => job.weekdaysAt("25:00")],
        ["weeklyOn()", (job: ScheduledJob) => job.weeklyOn([Weekday.Monday], "9:00")],
        ["monthlyOn()", (job: ScheduledJob) => job.monthlyOn([1], "06:5")],
        ["yearlyOn()", (job: ScheduledJob) => job.yearlyOn(1, 1, "24:00")],
    ] as const)("%s names itself when its time is refused", (builderName, build) =>
    {
        expectInvalidTime(build, `${builderName} takes a time of day as "HH:MM" on the 24-hour clock`);
    });
});

describe("timezone(): the zone an entry's frequency is read in", () =>
{
    test("an entry naming no zone is read in the application's app.timezone", () =>
    {
        const entry = declaredEntry((job) => job.dailyAt("09:00"), "Europe/London");

        expect(entry.occurrences.timeZone).toBe("Europe/London");
        // 09:00 in London is 08:00 UTC in British Summer Time.
        expect(runsOf(entry, 1, Instant.fromIso("2027-07-01T00:00:00.000Z"))).toEqual(["2027-07-01T08:00:00.000Z"]);
    });

    test("an entry naming a zone keeps it, whatever the application's zone is", () =>
    {
        const entry = declaredEntry((job) => job.dailyAt("09:00").timezone("America/New_York"), "Europe/London");

        expect(entry.occurrences.timeZone).toBe("America/New_York");
        // 09:00 in New York is 14:00 UTC in Eastern Standard Time, still to
        // come on the 10th, when it is 07:00 there.
        expect(runsOf(entry, 1)).toEqual(["2026-11-10T14:00:00.000Z"]);
    });

    test("an entry naming a zone needs no application zone at all", () =>
    {
        const entry = declaredEntry((job) => job.dailyAt("09:00").timezone("Asia/Tokyo"), null);

        expect(entry.occurrences.timeZone).toBe("Asia/Tokyo");
        expect(runsOf(entry, 1)).toEqual(["2026-11-11T00:00:00.000Z"]);
    });

    test("the same entry read in two zones is two entries, under two task keys", () =>
    {
        const inLondon = declaredEntry((job) => job.dailyAt("09:00"), "Europe/London");
        const inUtc = declaredEntry((job) => job.dailyAt("09:00").timezone("UTC"), "Europe/London");

        expect(inLondon.taskKey).not.toBe(inUtc.taskKey);
    });

    test("every entry hands Bun's parser its own zone explicitly, never leaving it to the machine's zone", () =>
    {
        const parseSpy = spyOn(Bun.cron as unknown as { parse: (...parseArguments: unknown[]) => Date | null }, "parse");

        try
        {
            const inLondon = declaredEntry((job) => job.dailyAt("09:00"), "Europe/London");
            const inKolkata = declaredEntry((job) => job.hourly().timezone("Asia/Kolkata"), "Europe/London");

            const callsWhileDeclaring = parseSpy.mock.calls.length;

            inLondon.occurrences.nextAfter(NOW);
            inLondon.occurrences.latestAtOrBefore(NOW);
            inKolkata.occurrences.nextAfter(NOW);

            const everyCall = parseSpy.mock.calls as unknown as readonly CronParseCall[];
            const callsAfterDeclaring = everyCall.slice(callsWhileDeclaring);

            // Every call, the checks made while the entries were declared
            // included, names a zone: the parser's own default is the
            // system's zone, which differs from one machine to the next.
            expect(everyCall.every((call) => typeof call[2]?.tz === "string" && call[2].tz.length > 0)).toBe(true);
            expect(new Set(callsAfterDeclaring.filter((call) => call[0] === "0 9 * * *").map((call) => call[2]?.tz))).toEqual(new Set(["Europe/London"]));
            expect(new Set(callsAfterDeclaring.filter((call) => call[0] === "0 * * * *").map((call) => call[2]?.tz))).toEqual(new Set(["Asia/Kolkata"]));
        }
        finally
        {
            parseSpy.mockRestore();
        }
    });
});

describe("weeklyOn(): one weekday or a list of them, at one time", () =>
{
    test("a list is written smallest first, Sunday as 0, and runs on each day given", () =>
    {
        const entry = declaredEntry((job) => job.weeklyOn([Weekday.Monday, Weekday.Wednesday, Weekday.Friday], "09:00"));

        expect(entry.occurrences.expression).toBe("0 9 * * 1,3,5");
        expect(runsOf(entry, 3)).toEqual([
            "2026-11-11T09:00:00.000Z",
            "2026-11-13T09:00:00.000Z",
            "2026-11-16T09:00:00.000Z",
        ]);
    });

    test("the weekend is written with Sunday first, as 0", () =>
    {
        expect(expressionOf((job) => job.weeklyOn([Weekday.Saturday, Weekday.Sunday], "10:30"))).toBe("30 10 * * 0,6");
    });

    test("all seven weekdays write 0 to 6", () =>
    {
        expect(expressionOf((job) => job.weeklyOn(Object.values(Weekday), "07:00"))).toBe("0 7 * * 0,1,2,3,4,5,6");
    });

    test("the same days in another order are the same entry: one expression, one task key", () =>
    {
        const inOrder = declaredEntry((job) => job.weeklyOn([Weekday.Monday, Weekday.Wednesday, Weekday.Friday], "09:00"));
        const reordered = declaredEntry((job) => job.weeklyOn([Weekday.Friday, Weekday.Monday, Weekday.Wednesday], "09:00"));

        expect(reordered.occurrences.expression).toBe(inOrder.occurrences.expression);
        expect(reordered.taskKey).toBe(inOrder.taskKey);
    });

    test("a single weekday and a list of one are the same entry", () =>
    {
        const single = declaredEntry((job) => job.weeklyOn(Weekday.Monday, "09:00"));
        const listOfOne = declaredEntry((job) => job.weeklyOn([Weekday.Monday], "09:00"));

        expect(single.occurrences.expression).toBe("0 9 * * 1");
        expect(listOfOne.taskKey).toBe(single.taskKey);
    });

    test("an empty list is refused, asking for at least one weekday", () =>
    {
        expectInvalidTime((job) => job.weeklyOn([], "09:00"), "weeklyOn() was given an empty list. Give at least one weekday.");
    });

    test("a weekday given twice is refused, naming it", () =>
    {
        expectInvalidTime(
            (job) => job.weeklyOn([Weekday.Monday, Weekday.Friday, Weekday.Monday], "09:00"),
            "weeklyOn() was given the weekday monday twice. Give each once."
        );
    });

    test.each([
        ["a made-up weekday", ["funday"]],
        ["a capitalised name, which is not how Weekday spells it", "Monday"],
        ["a weekday number", [1]],
        ["__proto__, which every object inherits", ["__proto__"]],
        ["constructor, which every object inherits", ["constructor"]],
        ["toString, which every object inherits", ["toString"]],
        ["a list with a hole in it", weekdaysWithAHole()],
        ["a good weekday beside a bad one", [Weekday.Monday, "someday"]],
    ] as const)("%s is refused as not a Weekday", (_label, weekdays) =>
    {
        expectInvalidTime(
            (job) => job.weeklyOn(weekdays as unknown as readonly Weekday[], "09:00"),
            "weeklyOn() takes a Weekday, such as Weekday.Monday, or a list of them, then a time."
        );
    });
});

describe("monthlyOn(): one day of the month or a list of them, at one time", () =>
{
    test("a list is written smallest first, and runs on each day given", () =>
    {
        const entry = declaredEntry((job) => job.monthlyOn([15, 1], "06:00"));

        expect(entry.occurrences.expression).toBe("0 6 1,15 * *");
        expect(runsOf(entry, 3)).toEqual([
            "2026-11-15T06:00:00.000Z",
            "2026-12-01T06:00:00.000Z",
            "2026-12-15T06:00:00.000Z",
        ]);
    });

    test("the days in another order are the same entry", () =>
    {
        const ascending = declaredEntry((job) => job.monthlyOn([1, 15], "06:00"));
        const descending = declaredEntry((job) => job.monthlyOn([15, 1], "06:00"));

        expect(descending.taskKey).toBe(ascending.taskKey);
    });

    test("a single day and a list of one are the same entry", () =>
    {
        const single = declaredEntry((job) => job.monthlyOn(1, "06:00"));
        const listOfOne = declaredEntry((job) => job.monthlyOn([1], "06:00"));

        expect(single.occurrences.expression).toBe("0 6 1 * *");
        expect(listOfOne.taskKey).toBe(single.taskKey);
    });

    test("the 31st is allowed, and runs only in the months that have one: November has none", () =>
    {
        const entry = declaredEntry((job) => job.monthlyOn(31, "06:00"));

        expect(runsOf(entry, 2)).toEqual(["2026-12-31T06:00:00.000Z", "2027-01-31T06:00:00.000Z"]);
    });

    test("an empty list is refused, asking for at least one day", () =>
    {
        expectInvalidTime((job) => job.monthlyOn([], "06:00"), "monthlyOn() was given an empty list. Give at least one day.");
    });

    test("a day given twice is refused, naming it", () =>
    {
        expectInvalidTime((job) => job.monthlyOn([1, 15, 1], "06:00"), "monthlyOn() was given the day 1 twice. Give each once.");
    });

    test.each([
        ["day 0", [1, 0]],
        ["day 32", [32]],
        ["day 1.5", [1.5]],
        ["a day as a string", ["1"]],
        ["negative zero, which is no day of the month", [-0]],
        ["NaN given twice, refused as no day before it could be refused as a repeat", [Number.NaN, Number.NaN]],
        ["Infinity", [Number.POSITIVE_INFINITY]],
        ["2^53 + 1", [2 ** 53 + 1]],
        ["a bare day outside the range", 0],
    ] as const)("%s is refused as no day of the month", (_label, days) =>
    {
        expectInvalidTime(
            (job) => job.monthlyOn(days as unknown as readonly number[], "06:00"),
            "monthlyOn() takes the day of the month, a whole number from 1 to 31, or a list of them, then a time."
        );
    });
});

describe("yearlyOn(): one day of one month or of a list of months, at one time", () =>
{
    test("yearlyOn(1, 1, \"09:00\") runs at 09:00 on New Year's Day", () =>
    {
        const entry = declaredEntry((job) => job.yearlyOn(1, 1, "09:00"));

        expect(entry.occurrences.expression).toBe("0 9 1 1 *");
        expect(runsOf(entry, 2)).toEqual(["2027-01-01T09:00:00.000Z", "2028-01-01T09:00:00.000Z"]);
    });

    test("the last minute of the year is allowed", () =>
    {
        const entry = declaredEntry((job) => job.yearlyOn(12, 31, "23:59"));

        expect(entry.occurrences.expression).toBe("59 23 31 12 *");
        expect(runsOf(entry, 1)).toEqual(["2026-12-31T23:59:00.000Z"]);
    });

    test("a list of months is written smallest first, and each month's run is read in the zone's own offset then", () =>
    {
        const entry = declaredEntry((job) => job.yearlyOn([12, 1, 8], 1, "09:00"));

        expect(entry.occurrences.expression).toBe("0 9 1 1,8,12 *");
        // 1 August falls in British Summer Time, so 09:00 is 08:00 UTC.
        expect(runsOf(entry, 3)).toEqual([
            "2026-12-01T09:00:00.000Z",
            "2027-01-01T09:00:00.000Z",
            "2027-08-01T08:00:00.000Z",
        ]);
    });

    test("the months in another order are the same entry, and a single month is a list of one", () =>
    {
        const firstOrder = declaredEntry((job) => job.yearlyOn([12, 1, 8], 1, "09:00"));
        const secondOrder = declaredEntry((job) => job.yearlyOn([1, 8, 12], 1, "09:00"));
        const single = declaredEntry((job) => job.yearlyOn(1, 1, "09:00"));
        const listOfOne = declaredEntry((job) => job.yearlyOn([1], 1, "09:00"));

        expect(secondOrder.taskKey).toBe(firstOrder.taskKey);
        expect(listOfOne.taskKey).toBe(single.taskKey);
    });

    test("the 29th of February is allowed, and runs in leap years only", () =>
    {
        const entry = declaredEntry((job) => job.yearlyOn(2, 29, "00:00"));

        // London keeps Greenwich Mean Time in February, so its midnight is UTC's.
        expect(runsOf(entry, 3)).toEqual([
            "2028-02-29T00:00:00.000Z",
            "2032-02-29T00:00:00.000Z",
            "2036-02-29T00:00:00.000Z",
        ]);
    });

    test("the 29th with February and August is allowed, and runs every August and every leap February", () =>
    {
        const entry = declaredEntry((job) => job.yearlyOn([2, 8], 29, "09:00"));

        expect(runsOf(entry, 3)).toEqual([
            "2027-08-29T08:00:00.000Z",
            "2028-02-29T09:00:00.000Z",
            "2028-08-29T08:00:00.000Z",
        ]);
    });

    test("the 31st of April is refused, naming April's longest day, the 30th", () =>
    {
        expectInvalidTime((job) => job.yearlyOn(4, 31, "09:00"), "yearlyOn() takes a day that month 4 has, a whole number from 1 to 30.");
    });

    test("the 30th of February is refused, naming February's longest day, the 29th", () =>
    {
        expectInvalidTime((job) => job.yearlyOn(2, 30, "09:00"), "yearlyOn() takes a day that month 2 has, a whole number from 1 to 29.");
    });

    test("a day one of the months given lacks is refused, naming the month that lacks it", () =>
    {
        expectInvalidTime(
            (job) => job.yearlyOn([1, 4], 31, "09:00"),
            "yearlyOn() takes a day that every month given has, a whole number from 1 to 30, the most that month 4 has."
        );
    });

    test("of several months that lack the day, the one with the fewest days is named", () =>
    {
        expectInvalidTime(
            (job) => job.yearlyOn([4, 2, 6], 30, "09:00"),
            "a whole number from 1 to 29, the most that month 2 has."
        );
    });

    test.each([
        ["day 0", 0],
        ["day 32", 32],
        ["day 1.5", 1.5],
        ["day NaN", Number.NaN],
    ] as const)("%s of January is refused, naming January's longest day", (_label, day) =>
    {
        expectInvalidTime((job) => job.yearlyOn(1, day, "09:00"), "yearlyOn() takes a day that month 1 has, a whole number from 1 to 31.");
    });

    test("an empty list of months is refused, asking for at least one", () =>
    {
        expectInvalidTime((job) => job.yearlyOn([], 1, "09:00"), "yearlyOn() was given an empty list. Give at least one month.");
    });

    test("a month given twice is refused, naming it", () =>
    {
        expectInvalidTime((job) => job.yearlyOn([3, 3], 1, "09:00"), "yearlyOn() was given the month 3 twice. Give each once.");
    });

    test.each([
        ["month 0", 0],
        ["month 13", 13],
        ["month 1.5", 1.5],
        ["month NaN", Number.NaN],
        ["a month as a string", "1"],
        ["month 13 inside a list", [1, 13]],
    ] as const)("%s is refused, naming the months' range", (_label, months) =>
    {
        expectInvalidTime(
            (job) => job.yearlyOn(months as unknown as readonly number[], 1, "09:00"),
            "yearlyOn() takes the month, a whole number from 1 (January) to 12 (December), or a list of them, then the day of the month and a time."
        );
    });
});
