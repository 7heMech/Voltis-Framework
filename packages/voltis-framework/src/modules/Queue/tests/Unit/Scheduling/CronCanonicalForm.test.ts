import { describe, expect, test } from "bun:test";

import { CronCanonicalForm } from "#voltis/modules/Queue/Scheduling/Internal/CronCanonicalForm";

/**
 * `CronCanonicalForm` gives one text to every cron expression that comes
 * due at the same wall-clock times, which is what keys a schedule entry, so
 * two entries written differently but meaning the same are refused as one
 * entry declared twice. Getting it wrong one way refuses two entries that
 * differ; the other way lets one entry queue every run twice. So every
 * claim of sameness below is checked against Bun's own occurrences, and the
 * Bun rules the form rests on are pinned, so a Bun upgrade that changes
 * one fails here rather than in a schedule.
 */

/** `Bun.cron.parse`, typed as the scheduler calls it. */
type CronParser = (expression: string, from: number, options: { readonly tz: string }) => Date | null;

const parse = (Bun.cron as unknown as { readonly parse: CronParser }).parse;

/** A Thursday, in a year before a leap year, so a walk crosses a 29 February. */
const WALK_START_MS = Date.UTC(2027, 0, 1);

/** The first `count` occurrences of `expression` after `fromMs`, in UTC, as epoch milliseconds. */
function occurrencesOf(expression: string, count: number, fromMs: number = WALK_START_MS): readonly number[]
{
    const occurrences: number[] = [];
    let afterMs = fromMs;

    while (occurrences.length < count)
    {
        const next = parse(expression, afterMs, { tz: "UTC" });

        if (next === null)
        {
            break;
        }

        occurrences.push(next.getTime());
        afterMs = next.getTime();
    }

    return occurrences;
}

/**
 * Whether the two expressions come due at the same times through every
 * occurrence from the walk's start until `count` of the first have passed,
 * which reaches past a 29 February for anything rarer than daily.
 */
function comeDueAlike(first: string, second: string, count: number = 400): boolean
{
    return JSON.stringify(occurrencesOf(first, count)) === JSON.stringify(occurrencesOf(second, count));
}

/** Pairs written differently that come due at the same times. */
const SAME_TIMES: readonly (readonly [string, string, string])[] = [
    ["a weekday by number and by name", "0 9 * * 1", "0 9 * * MON"],
    ["a weekday's name in any case", "0 9 * * mon", "0 9 * * Monday"],
    ["Sunday as 0 and as 7", "0 0 * * 0", "0 0 * * 7"],
    ["a month by number and by name", "0 0 1 6 *", "0 0 1 JUN *"],
    ["a range of names and of numbers", "0 9 * * MON-FRI", "0 9 * * 1-5"],
    ["a list in any order, with a repeat", "30,0 9 * * *", "0,30,0 9 * * *"],
    ["a range of one value and the value", "0 9-9 * * *", "0 9 * * *"],
    ["leading zeros", "00 09 * * *", "0 9 * * *"],
    ["uneven spacing", "  0   9 *  * *  ", "0 9 * * *"],
    ["a step and the list it makes", "*/15 * * * *", "0,15,30,45 * * * *"],
    ["a step from a start and its list", "0 9/3 * * *", "0 9,12,15,18,21 * * *"],
    ["every minute written as a range", "0-59 * * * *", "* * * * *"],
    ["every hour written as a step of one", "0 */1 * * *", "0 * * * *"],
    ["every month listed", "0 0 1 1-12 *", "0 0 1 * *"],
    ["every weekday listed, with the days of the month unused", "0 9 * * 0-6", "0 9 * * *"],
    ["every weekday listed with 7 for Sunday", "0 9 * * 1-7", "0 9 * * *"],
    ["every day of the month listed, with the weekdays unused", "0 9 1-31 * *", "0 9 * * *"],
    ["@daily and its five fields", "@daily", "0 0 * * *"],
    ["@midnight and @daily", "@midnight", "@daily"],
    ["@hourly and its five fields", "@hourly", "0 * * * *"],
    ["@weekly and its five fields", "@weekly", "0 0 * * 0"],
    ["@monthly and its five fields", "@monthly", "0 0 1 * *"],
    ["@yearly and @annually", "@yearly", "@annually"],
    ["@annually and its five fields", "@annually", "0 0 1 1 *"],
    ["a nickname in capitals", "@DAILY", "@daily"],
    ["every day of April, by range and by star", "0 0 1-30 4 *", "0 0 * 4 *"],
    ["every day of February, the 29th included, by range and by star", "0 0 1-29 2 *", "0 0 * 2 *"],
    ["the 31st, of a month that has none and one that has", "0 0 31 2,3 *", "0 0 31 3 *"],
    ["the 30th and 31st of February and March, and of March", "0 0 30,31 2,3 *", "0 0 30,31 3 *"],
    ["both day fields used, with every weekday: every day", "0 0 15 * 0-6", "0 0 * * *"],
    ["both day fields used, with every date: every day", "0 0 1-31 * 1", "0 0 * * *"],
    ["both day fields used, with a step of one on the dates: every day", "0 0 */1 * 1", "0 0 * * *"],
    ["both used, the date one no month in it has: the weekday alone", "0 0 31 2 1", "0 0 * 2 1"],
    ["both used, a date no month in it has beside one it has: that date left out", "0 0 15,31 4 FRI", "0 0 15 4 FRI"],
    ["both used, in either order of listing", "0 0 15,1 * FRI,MON", "0 0 1,15 * 1,5"],
    ["the friendly weekdays() and its cron", "0 0 * * 1-5", "0 0 * * MON-FRI"],
];

/** Pairs that look alike but come due at different times. */
const DIFFERENT_TIMES: readonly (readonly [string, string, string])[] = [
    ["a weekday with the dates unused, and with every date listed", "0 0 * * 1", "0 0 1-31 * 1"],
    ["a weekday with the dates unused, and with a step of one on them", "0 0 * * 1", "0 0 */1 * 1"],
    ["the odd dates, and the odd dates or Mondays", "0 0 */2 * *", "0 0 */2 * 1"],
    ["the 1st to the 28th of February, and every day of it", "0 0 1-28 2 *", "0 0 * 2 *"],
    ["the 15th, and the 15th or Fridays", "0 0 15 * *", "0 0 15 * FRI"],
    ["Fridays, and the 15th or Fridays", "0 0 * * FRI", "0 0 15 * FRI"],
    ["nine o'clock, and nine minutes past every hour", "0 9 * * *", "9 * * * *"],
    ["the 1st of every month, and every Sunday", "@monthly", "@weekly"],
    ["Sunday, and Saturday", "0 0 * * 0", "0 0 * * 6"],
];

describe("CronCanonicalForm.of(): one form for expressions that come due at the same times", () =>
{
    test.each(SAME_TIMES)("%s share one form, and Bun agrees they come due alike", (_label, first, second) =>
    {
        expect(comeDueAlike(first, second)).toBe(true);
        expect(CronCanonicalForm.of(first)).toBe(CronCanonicalForm.of(second));
    });

    test.each(DIFFERENT_TIMES)("%s have forms of their own, and Bun agrees they differ", (_label, first, second) =>
    {
        expect(comeDueAlike(first, second, 2_000)).toBe(false);
        expect(CronCanonicalForm.of(first)).not.toBe(CronCanonicalForm.of(second));
    });

    test("the form says what it stands for, field by field, with every value a field can hold written as a star", () =>
    {
        expect(CronCanonicalForm.of("0 9 * * *")).toBe("minutes=0|hours=9|months=*|days=every");
        expect(CronCanonicalForm.of("*/20 8-10 * JAN,JUL MON")).toBe("minutes=0,20,40|hours=8,9,10|months=1,7|days=weekdays:1");
        expect(CronCanonicalForm.of("0 0 15 * FRI")).toBe("minutes=0|hours=0|months=*|days=dates:15|weekdays:5");
        expect(CronCanonicalForm.of("0 0 31 2,3 *")).toBe("minutes=0|hours=0|months=3|days=dates:31");
    });

    test("an expression that is not five fields once a nickname is expanded keeps its own text, its spacing made even", () =>
    {
        // Bun 1.4.5 refuses every such expression, so none reaches a schedule
        // today; one a later Bun accepted would be known by its text.
        expect(CronCanonicalForm.of("  @every_minute ")).toBe("as-written:@every_minute");
        expect(CronCanonicalForm.of("0 9 * *")).toBe("as-written:0 9 * *");
    });

    test("random expressions that share a form come due alike, so the form never makes two different schedules one", () =>
    {
        const fieldChoices: readonly (readonly string[])[] = [
            ["0", "30", "*/15", "0,30", "0-59", "*", "15/15"],
            ["9", "*/6", "9-17", "0", "*", "23"],
            ["*", "1", "15", "31", "1-31", "*/2", "30,31", "29"],
            ["*", "2", "1-12", "FEB,MAR", "4", "JAN-JUN"],
            ["*", "1", "0-6", "MON-FRI", "7", "0,6", "*/2"],
        ];
        const expressionsByForm = new Map<string, string>();
        let seed = 20_261_112;
        let comparedPairCount = 0;

        // A fixed seed, so a failure reproduces.
        const nextIndex = (length: number): number =>
        {
            seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

            return seed % length;
        };

        for (let draw = 0; draw < 400; draw += 1)
        {
            const expression = fieldChoices.map((choices) => choices[nextIndex(choices.length)]).join(" ");

            if (occurrencesOf(expression, 1).length === 0)
            {
                continue;
            }

            const form = CronCanonicalForm.of(expression);
            const earlierExpression = expressionsByForm.get(form);

            if (earlierExpression === undefined)
            {
                expressionsByForm.set(form, expression);

                continue;
            }

            comparedPairCount += 1;
            expect({ expression: expression, comesDueAlike: comeDueAlike(earlierExpression, expression, 300) })
                .toEqual({ expression: expression, comesDueAlike: true });
        }

        // The draw must have compared enough pairs to mean something.
        expect(comparedPairCount).toBeGreaterThan(50);
    });
});

describe("the Bun rules the form rests on", () =>
{
    test("a day field counts as unused only when written as exactly a star: a step of one or a full range is used", () =>
    {
        // Used alongside Monday, a field matching every date makes every day due.
        expect(occurrencesOf("0 0 */1 * 1", 3)).toEqual(occurrencesOf("0 0 * * *", 3));
        expect(occurrencesOf("0 0 1-31 * 1", 3)).toEqual(occurrencesOf("0 0 * * *", 3));
        expect(occurrencesOf("0 0 *,1 * 1", 3)).toEqual(occurrencesOf("0 0 * * *", 3));
        // Written as a star, it is unused, and only Mondays are due.
        expect(occurrencesOf("0 0 * * 1", 2)).toEqual([Date.UTC(2027, 0, 4), Date.UTC(2027, 0, 11)]);
    });

    test("with both day fields used, a day is due when either matches", () =>
    {
        // The 15th, a Friday or not, and every Friday.
        expect(occurrencesOf("0 0 15 * FRI", 4)).toEqual([
            Date.UTC(2027, 0, 8),
            Date.UTC(2027, 0, 15),
            Date.UTC(2027, 0, 22),
            Date.UTC(2027, 0, 29),
        ]);
        expect(occurrencesOf("0 0 15 * MON", 3)).toEqual([Date.UTC(2027, 0, 4), Date.UTC(2027, 0, 11), Date.UTC(2027, 0, 15)]);
    });

    test("every nickname the form expands comes due as its five fields do, and an unknown one is refused", () =>
    {
        const expansions: readonly (readonly [string, string])[] = [
            ["@yearly", "0 0 1 1 *"],
            ["@annually", "0 0 1 1 *"],
            ["@monthly", "0 0 1 * *"],
            ["@weekly", "0 0 * * 0"],
            ["@daily", "0 0 * * *"],
            ["@midnight", "0 0 * * *"],
            ["@hourly", "0 * * * *"],
        ];

        for (const [nickname, fields] of expansions)
        {
            expect({ nickname: nickname, comesDueAlike: comeDueAlike(nickname, fields, 30) }).toEqual({ nickname: nickname, comesDueAlike: true });
        }

        expect(() => parse("@reboot", WALK_START_MS, { tz: "UTC" })).toThrow("Invalid cron expression");
    });

    test("names are read in any case and in full, and Sunday is both 0 and 7", () =>
    {
        expect(comeDueAlike("0 0 * * sun", "0 0 * * Sunday", 10)).toBe(true);
        expect(comeDueAlike("0 0 * * 0", "0 0 * * 7", 10)).toBe(true);
        expect(comeDueAlike("0 0 1 jan *", "0 0 1 January *", 10)).toBe(true);
    });
});
