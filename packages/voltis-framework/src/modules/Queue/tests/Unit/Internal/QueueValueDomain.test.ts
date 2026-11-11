import { describe, expect, test } from "bun:test";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { QueueValueRule } from "@voltis/modules/Queue/Types/QueueValueRule";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * The domains every queue value is judged against, wherever it is
 * written: `config/queue.ts`, a job class's statics, a call's options,
 * `--queue`. Each bound is a mechanical edge — what a row can store,
 * what an `integer` column holds, what a timer can arm, what the
 * `--queue` list can parse — so each is pinned at the edge and one
 * past it. Durations and backoffs are recognised by their shape and
 * brand, never by `instanceof`, since a config file can build them from
 * another bundle copy of the framework.
 */

const MAXIMUM_TIMER_WINDOW_MS = PromiseSettlement.MAX_WINDOW_MS;

/**
 * A Duration as another bundle copy's class looks here: the two methods
 * the domain reads, on a class of its own whose methods read `this`, so
 * a check that called them detached would fail.
 */
class ForeignDuration
{
    public constructor(
        private readonly lengthMs: unknown,
        private readonly calendarUnits: boolean = false
    ) {}

    public hasCalendarUnits(): boolean
    {
        return this.calendarUnits;
    }

    public toMilliseconds(): unknown
    {
        return this.lengthMs;
    }
}

function foreignDuration(lengthMs: unknown, calendarUnits: boolean = false): Duration
{
    return new ForeignDuration(lengthMs, calendarUnits) as unknown as Duration;
}

function millisecondsLong(lengthMs: number): Duration
{
    return Duration.ofMilliseconds(lengthMs);
}

/** Values that are not durations at all, which every duration rule refuses. */
const NOT_DURATIONS: readonly (readonly [string, unknown])[] = [
    ["null", null],
    ["undefined", undefined],
    ["a number of milliseconds", 1_000],
    ["an ISO 8601 string", "PT1S"],
    ["an empty object", {}],
    ["a Date", new Date(1_000)],
    ["an object with only toMilliseconds()", { toMilliseconds: function(): number { return 1_000; } }],
    ["an object with only hasCalendarUnits()", { hasCalendarUnits: function(): boolean { return false; } }],
    [
        "a function carrying both methods",
        Object.assign(function(): void {}, {
            hasCalendarUnits: function(): boolean { return false; },
            toMilliseconds: function(): number { return 1_000; },
        }),
    ],
];

/** Every duration rule, for the cases they all share. */
const DURATION_RULES: readonly (readonly [string, QueueValueRule])[] = [
    ["TIMEOUT", QueueValueDomain.TIMEOUT],
    ["TIMER_WINDOW", QueueValueDomain.TIMER_WINDOW],
    ["TIMER_WINDOW_OR_ZERO", QueueValueDomain.TIMER_WINDOW_OR_ZERO],
    ["FIXED_DURATION", QueueValueDomain.FIXED_DURATION],
];

// `null` is TIMEOUT's no limit, so that one pairing is left out here and
// pinned on its own below.
const durationRuleRows = DURATION_RULES.flatMap(([ruleName, rule]) =>
    NOT_DURATIONS
        .filter(([, value]) => ruleName !== "TIMEOUT" || value !== null)
        .map(([description, value]) => [ruleName, description, rule, value] as const)
);

describe("queue names — QUEUE_NAME and APP_QUEUE_NAME", () =>
{
    test.each([
        ["a plain word", "default"],
        ["one character", "a"],
        ["hyphens, underscores and digits", "emails-high_2"],
        ["a colon, a dot and a slash", "reports:nightly.v2/eu"],
        ["accented letters", "r\u00E9servations"],
        ["a combining mark", "cafe\u0301"],
        ["an emoji, a surrogate pair", "alerts\u{1F6A8}"],
        ["ten thousand characters, since a text column has no length to keep to", "q".repeat(10_000)],
    ])("%s is a queue name, for the framework and for an application", (_, name) =>
    {
        expect(QueueValueDomain.QUEUE_NAME.accepts(name)).toBe(true);
        expect(QueueValueDomain.APP_QUEUE_NAME.accepts(name)).toBe(true);
    });

    test.each([
        ["the empty string", ""],
        ["a space", "a b"],
        ["a leading space", " default"],
        ["a trailing space", "default "],
        ["a tab", "a\tb"],
        ["a line feed", "a\nb"],
        ["a carriage return", "a\rb"],
        ["a no-break space", "a\u00A0b"],
        ["a line separator", "a\u2028b"],
        ["a paragraph separator", "a\u2029b"],
        ["a byte order mark", "a\uFEFFb"],
        ["an ideographic space", "a\u3000b"],
        ["a comma, which splits the --queue list", "documents,default"],
        ["a comma alone", ","],
    ])("%s is refused, since a name travels in --queue and in terminal output", (_, name) =>
    {
        expect(QueueValueDomain.QUEUE_NAME.accepts(name)).toBe(false);
        expect(QueueValueDomain.APP_QUEUE_NAME.accepts(name)).toBe(false);
    });

    test.each([
        ["NUL", "a\x00b"],
        ["DEL", "a\x7Fb"],
        ["ESC, which starts a terminal escape sequence", "a\x1Bb"],
        ["the C1 next-line character, a control character that is not whitespace", "a\u0085b"],
        ["the C1 control sequence introducer", "a\u009Bb"],
    ])("a control character, %s, is refused", (_, name) =>
    {
        // U+0085 and U+009B are not `\s`: only the control-character
        // class refuses them.
        expect(QueueValueDomain.QUEUE_NAME.accepts(name)).toBe(false);
        expect(QueueValueDomain.APP_QUEUE_NAME.accepts(name)).toBe(false);
    });

    test.each([
        ["a lone high surrogate between letters", "a\uD800b"],
        ["a lone low surrogate between letters", "a\uDC00b"],
        ["a lone high surrogate on its own", "\uD83D"],
        ["a pair in the wrong order", "\uDE00\uD83D"],
    ])("%s is refused, since it has no UTF-8 form to store", (_, name) =>
    {
        expect(name.isWellFormed()).toBe(false);
        expect(QueueValueDomain.QUEUE_NAME.accepts(name)).toBe(false);
        expect(QueueValueDomain.APP_QUEUE_NAME.accepts(name)).toBe(false);
    });

    test.each([
        ["a zero-width space", "a\u200Bb"],
        ["a zero-width joiner", "a\u200Db"],
        ["a zero-width non-joiner", "a\u200Cb"],
        ["a word joiner", "a\u2060b"],
        ["a soft hyphen", "a\u00ADb"],
        ["a left-to-right mark", "a\u200Eb"],
        ["a right-to-left override, which shows the text after it reversed", "a\u202Eb"],
        ["a right-to-left isolate", "a\u2067b"],
        ["a tag character, outside the basic plane", "a\u{E0041}b"],
        ["a zero-width space alone, a name that shows as nothing", "\u200B"],
    ])("%s is refused: a format character that a terminal does not show, or that reorders the text, could make two queues look like one", (_, name) =>
    {
        // None of these is `\s` or a control character: only the format
        // class refuses them.
        expect(/\s|\p{Cc}/u.test(name)).toBe(false);
        expect(QueueValueDomain.QUEUE_NAME.accepts(name)).toBe(false);
        expect(QueueValueDomain.APP_QUEUE_NAME.accepts(name)).toBe(false);
    });

    test.each([
        ["null", null],
        ["undefined", undefined],
        ["a number", 7],
        ["an array of one name", ["default"]],
        ["a String object", new String("default")],
        ["an object that stringifies to a name", { toString: function(): string { return "default"; } }],
    ])("%s is not a queue name: only a string is", (_, value) =>
    {
        expect(QueueValueDomain.QUEUE_NAME.accepts(value)).toBe(false);
        expect(QueueValueDomain.APP_QUEUE_NAME.accepts(value)).toBe(false);
    });

    test("'voltis', the framework's own queue, is a name a row may hold, and one an application may not supply", () =>
    {
        expect(QueueValueDomain.INTERNAL_QUEUE_NAME).toBe("voltis");
        expect(QueueValueDomain.QUEUE_NAME.accepts("voltis")).toBe(true);
        expect(QueueValueDomain.APP_QUEUE_NAME.accepts("voltis")).toBe(false);
    });

    test("names compare exactly, as a row stores them, so 'Voltis' and 'voltis-high' are other queues an application may use", () =>
    {
        for (const otherQueue of ["Voltis", "VOLTIS", "voltis-high", "voltis2", "my-voltis"])
        {
            expect(QueueValueDomain.APP_QUEUE_NAME.accepts(otherQueue)).toBe(true);
        }
    });

    test("each rule states its requirement, the application's naming the framework's queue and why it is out", () =>
    {
        expect(QueueValueDomain.QUEUE_NAME.requirement).toBe(
            "must be a non-empty name with no whitespace, commas, control characters or invisible formatting " +
            "characters, such as a zero-width space or a right-to-left override."
        );
        expect(QueueValueDomain.APP_QUEUE_NAME.requirement).toBe(
            "must be a non-empty name with no whitespace, commas, control characters or invisible formatting " +
            "characters, such as a zero-width space or a right-to-left override, and not 'voltis', the queue the " +
            "framework keeps for its own jobs."
        );
    });
});

describe("maxAttempts — MAX_ATTEMPTS", () =>
{
    test("the ceiling is one below the most an integer column holds, so the count of a worker crash on the last attempt still fits", () =>
    {
        expect(QueueValueDomain.MAXIMUM_ATTEMPTS).toBe(2_147_483_646);
        expect(QueueValueDomain.MAXIMUM_ATTEMPTS).toBe(2 ** 31 - 2);
    });

    test.each([
        ["one attempt", 1],
        ["two attempts", 2],
        ["the ceiling", 2_147_483_646],
    ])("%s is accepted", (_, attempts) =>
    {
        expect(QueueValueDomain.MAX_ATTEMPTS.accepts(attempts)).toBe(true);
    });

    test.each([
        ["one past the ceiling, the most an integer column holds", 2_147_483_647],
        ["zero", 0],
        ["negative zero", -0],
        ["minus one", -1],
        ["a fraction", 1.5],
        ["just above one", 1.000_000_1],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["-Infinity", Number.NEGATIVE_INFINITY],
        ["the largest safe integer", Number.MAX_SAFE_INTEGER],
        ["2^53, past the safe range", 2 ** 53],
        ["1e21, which stringifies to exponential notation", 1e21],
    ])("%s is refused", (_, attempts) =>
    {
        expect(QueueValueDomain.MAX_ATTEMPTS.accepts(attempts)).toBe(false);
    });

    test.each([
        ["a numeric string", "3"],
        ["a bigint", 3n],
        ["a Number object", new Number(3)],
        ["null", null],
        ["undefined", undefined],
        ["a boolean", true],
    ])("%s is refused: only a number is a count", (_, attempts) =>
    {
        expect(QueueValueDomain.MAX_ATTEMPTS.accepts(attempts)).toBe(false);
    });

    test("the requirement names the range", () =>
    {
        expect(QueueValueDomain.MAX_ATTEMPTS.requirement).toBe("must be a whole number from 1 to 2147483646.");
    });
});

describe("timer windows — TIMEOUT, TIMER_WINDOW and TIMER_WINDOW_OR_ZERO", () =>
{
    test("the ceiling is the longest a timer can arm, past which setTimeout fires at once", () =>
    {
        expect(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS).toBe(MAXIMUM_TIMER_WINDOW_MS);
        expect(MAXIMUM_TIMER_WINDOW_MS).toBe(2 ** 31 - 1);
    });

    test("TIMER_WINDOW takes one millisecond up to the ceiling, and nothing past it", () =>
    {
        expect(QueueValueDomain.TIMER_WINDOW.accepts(millisecondsLong(1))).toBe(true);
        expect(QueueValueDomain.TIMER_WINDOW.accepts(Duration.ofDays(24))).toBe(true);
        expect(QueueValueDomain.TIMER_WINDOW.accepts(millisecondsLong(MAXIMUM_TIMER_WINDOW_MS))).toBe(true);

        expect(QueueValueDomain.TIMER_WINDOW.accepts(millisecondsLong(MAXIMUM_TIMER_WINDOW_MS + 1))).toBe(false);
        expect(QueueValueDomain.TIMER_WINDOW.accepts(Duration.ofDays(25))).toBe(false);
    });

    test("TIMER_WINDOW refuses zero, since a lease or a poll of no length never waits, and anything negative", () =>
    {
        expect(QueueValueDomain.TIMER_WINDOW.accepts(Duration.ZERO)).toBe(false);
        expect(QueueValueDomain.TIMER_WINDOW.accepts(millisecondsLong(0))).toBe(false);
        expect(QueueValueDomain.TIMER_WINDOW.accepts(millisecondsLong(-1))).toBe(false);
    });

    test("TIMER_WINDOW_OR_ZERO takes zero, for a drain that does not wait, up to the ceiling", () =>
    {
        expect(QueueValueDomain.TIMER_WINDOW_OR_ZERO.accepts(Duration.ZERO)).toBe(true);
        expect(QueueValueDomain.TIMER_WINDOW_OR_ZERO.accepts(millisecondsLong(MAXIMUM_TIMER_WINDOW_MS))).toBe(true);

        expect(QueueValueDomain.TIMER_WINDOW_OR_ZERO.accepts(millisecondsLong(MAXIMUM_TIMER_WINDOW_MS + 1))).toBe(false);
        expect(QueueValueDomain.TIMER_WINDOW_OR_ZERO.accepts(millisecondsLong(-1))).toBe(false);
    });

    test("TIMEOUT takes null for no limit, and otherwise what TIMER_WINDOW takes", () =>
    {
        expect(QueueValueDomain.TIMEOUT.accepts(null)).toBe(true);
        expect(QueueValueDomain.TIMEOUT.accepts(millisecondsLong(1))).toBe(true);
        expect(QueueValueDomain.TIMEOUT.accepts(millisecondsLong(MAXIMUM_TIMER_WINDOW_MS))).toBe(true);

        expect(QueueValueDomain.TIMEOUT.accepts(Duration.ZERO)).toBe(false);
        expect(QueueValueDomain.TIMEOUT.accepts(millisecondsLong(MAXIMUM_TIMER_WINDOW_MS + 1))).toBe(false);
        expect(QueueValueDomain.TIMEOUT.accepts(millisecondsLong(-1))).toBe(false);
    });

    test("TIMEOUT does not take undefined as no limit: only null means that", () =>
    {
        expect(QueueValueDomain.TIMEOUT.accepts(undefined)).toBe(false);
    });

    test("each rule states its requirement", () =>
    {
        expect(QueueValueDomain.TIMEOUT.requirement).toBe(
            "must be null for no limit, or a Duration of a fixed length, so not months or years, longer than zero " +
            "and no longer than a timer can arm (about 24 days)."
        );
        expect(QueueValueDomain.TIMER_WINDOW.requirement).toBe(
            "must be a Duration of a fixed length, so not months or years, longer than zero and no longer than a " +
            "timer can arm (about 24 days)."
        );
        expect(QueueValueDomain.TIMER_WINDOW_OR_ZERO.requirement).toBe(
            "must be a Duration of a fixed length, so not months or years, not negative and no longer than a timer " +
            "can arm (about 24 days)."
        );
    });
});

describe("FIXED_DURATION — a wait stored as a time, with no timer ceiling", () =>
{
    test.each([
        ["zero", Duration.ZERO],
        ["one millisecond", millisecondsLong(1)],
        ["past the timer ceiling", millisecondsLong(MAXIMUM_TIMER_WINDOW_MS + 1)],
        ["a thousand years of days", Duration.ofDays(365_250)],
        ["the largest safe number of milliseconds", millisecondsLong(Number.MAX_SAFE_INTEGER)],
        ["negative zero, which is zero", millisecondsLong(-0)],
    ])("%s is accepted", (_, duration) =>
    {
        expect(QueueValueDomain.FIXED_DURATION.accepts(duration)).toBe(true);
    });

    test.each([
        ["minus one millisecond", millisecondsLong(-1)],
        ["2^53 milliseconds, past the safe range", millisecondsLong(2 ** 53)],
        ["half a millisecond", millisecondsLong(0.5)],
    ])("%s is refused", (_, duration) =>
    {
        expect(QueueValueDomain.FIXED_DURATION.accepts(duration)).toBe(false);
    });

    test("the requirement says what a fixed length is", () =>
    {
        expect(QueueValueDomain.FIXED_DURATION.requirement)
            .toBe("must be a Duration of a fixed length, so not months or years, and not negative.");
    });
});

describe("every duration rule refuses calendar units and anything that is not a duration", () =>
{
    test.each(DURATION_RULES)("%s refuses months and years, which have no fixed length", (_, rule) =>
    {
        expect(rule.accepts(Duration.ofMonths(1))).toBe(false);
        expect(rule.accepts(Duration.ofYears(1))).toBe(false);
        expect(rule.accepts(Duration.of({ months: 1, days: 1 }))).toBe(false);
    });

    test.each(DURATION_RULES)("%s takes weeks and days, which have a fixed length", (_, rule) =>
    {
        expect(rule.accepts(Duration.ofDays(1))).toBe(true);
        expect(rule.accepts(Duration.ofWeeks(1))).toBe(true);
    });

    test.each(DURATION_RULES)("%s refuses a fractional millisecond, which no timer or row holds", (_, rule) =>
    {
        expect(rule.accepts(Duration.ofSeconds(0.0015))).toBe(false);
    });

    test.each(durationRuleRows)("%s refuses %s", (_, __, rule, value) =>
    {
        expect(rule.accepts(value)).toBe(false);
    });
});

describe("fixedMillisecondsOf() — a Duration recognised by its shape, from any bundle copy", () =>
{
    test("a Duration from this copy gives its whole milliseconds", () =>
    {
        expect(QueueValueDomain.fixedMillisecondsOf(Duration.ofMinutes(2))).toBe(120_000);
        expect(QueueValueDomain.fixedMillisecondsOf(Duration.ZERO)).toBe(0);
    });

    test("a Duration from another bundle copy, a class of its own whose methods read `this`, is one", () =>
    {
        expect(foreignDuration(45_000) instanceof Duration).toBe(false);
        expect(QueueValueDomain.fixedMillisecondsOf(foreignDuration(45_000))).toBe(45_000);
        expect(QueueValueDomain.TIMER_WINDOW.accepts(foreignDuration(45_000))).toBe(true);
        expect(QueueValueDomain.FIXED_DURATION.accepts(foreignDuration(0))).toBe(true);
    });

    test("a foreign Duration with calendar units has no fixed length", () =>
    {
        expect(QueueValueDomain.fixedMillisecondsOf(foreignDuration(45_000, true))).toBeNull();
        expect(QueueValueDomain.TIMER_WINDOW.accepts(foreignDuration(45_000, true))).toBe(false);
    });

    test.each([
        ["a numeric string", "1000"],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["a fraction", 1.5],
        ["2^53", 2 ** 53],
        ["a bigint", 1_000n],
        ["undefined", undefined],
    ])("a look-alike whose length is %s has no fixed length", (_, lengthMs) =>
    {
        expect(QueueValueDomain.fixedMillisecondsOf(foreignDuration(lengthMs))).toBeNull();
    });

    test.each(NOT_DURATIONS)("%s is not a duration", (_, value) =>
    {
        expect(QueueValueDomain.fixedMillisecondsOf(value)).toBeNull();
    });

    test("a duration holding months is refused without asking it for milliseconds, which it would throw for", () =>
    {
        // Duration.toMilliseconds() throws for calendar units: the check
        // must answer before it is reached.
        expect(() => Duration.ofMonths(1).toMilliseconds()).toThrow();
        expect(QueueValueDomain.fixedMillisecondsOf(Duration.ofMonths(1))).toBeNull();
    });
});

describe("BACKOFF and ON_LEASE_LOST", () =>
{
    test("a backoff from either factory is one, and so is one carrying the brand from another bundle copy", () =>
    {
        const fromAnotherCopy = { [Symbol.for("voltis.framework.JobProtocol.backoff")]: true };

        expect(QueueValueDomain.BACKOFF.accepts(Backoff.fixed(Duration.ofSeconds(5)))).toBe(true);
        expect(QueueValueDomain.BACKOFF.accepts(Backoff.exponential({ from: Duration.ofSeconds(1), upTo: Duration.ofMinutes(1) }))).toBe(true);
        expect(fromAnotherCopy instanceof Backoff).toBe(false);
        expect(QueueValueDomain.BACKOFF.accepts(fromAnotherCopy)).toBe(true);
    });

    test.each([
        ["a backoff's plain data", { kind: "fixed", everyMs: 1_000 }],
        ["a Duration", Duration.ofSeconds(5)],
        ["null", null],
        ["undefined", undefined],
        ["the brand set to a truthy string", { [Symbol.for("voltis.framework.JobProtocol.backoff")]: "true" }],
    ])("%s is not a backoff", (_, value) =>
    {
        expect(QueueValueDomain.BACKOFF.accepts(value)).toBe(false);
    });

    test("only the two LeaseLost values are what happens when a lease lapses", () =>
    {
        expect(QueueValueDomain.ON_LEASE_LOST.accepts(LeaseLost.Retry)).toBe(true);
        expect(QueueValueDomain.ON_LEASE_LOST.accepts(LeaseLost.Fail)).toBe(true);

        for (const notLeaseLost of ["Retry", "RETRY", "retry ", "failed", "", null, undefined, 1, true])
        {
            expect(QueueValueDomain.ON_LEASE_LOST.accepts(notLeaseLost)).toBe(false);
        }
    });

    test("each rule states its requirement", () =>
    {
        expect(QueueValueDomain.BACKOFF.requirement).toBe("must be a Backoff, from Backoff.fixed() or Backoff.exponential().");
        expect(QueueValueDomain.ON_LEASE_LOST.requirement).toBe("must be LeaseLost.Retry or LeaseLost.Fail.");
    });
});

describe("the latest storable time — MAXIMUM_EPOCH_MS and endsByLatestStorableTime()", () =>
{
    const latestMs = QueueValueDomain.MAXIMUM_EPOCH_MS;

    test("the latest time the queue can store is the latest Instant, 13 September 275760", () =>
    {
        expect(latestMs).toBe(Instant.LATEST.toEpochMilliseconds());
        expect(latestMs).toBe(8_640_000_000_000_000);
        expect(new Date(latestMs).toISOString()).toBe("+275760-09-13T00:00:00.000Z");
    });

    test("a wait that ends by it has an Instant at its end; one a millisecond later could not be written", () =>
    {
        // The edge is a safe integer, so the arithmetic below is exact.
        expect(Number.isSafeInteger(latestMs + 1)).toBe(true);
        expect(Instant.fromEpochMilliseconds(latestMs).toEpochMilliseconds()).toBe(latestMs);
        expect(() => Instant.fromEpochMilliseconds(latestMs + 1)).toThrow(RangeError);
    });

    test("a wait ending exactly at the edge ends by it, and one ending a millisecond later does not", () =>
    {
        expect(QueueValueDomain.endsByLatestStorableTime(0, latestMs)).toBe(true);
        expect(QueueValueDomain.endsByLatestStorableTime(0, latestMs + 1)).toBe(false);
        expect(QueueValueDomain.endsByLatestStorableTime(latestMs - 1_000, 1_000)).toBe(true);
        expect(QueueValueDomain.endsByLatestStorableTime(latestMs - 1_000, 1_001)).toBe(false);
    });

    test("the wait is counted from where it starts, not from 1970", () =>
    {
        const now = Instant.fromIso("2026-11-11T09:00:00Z").toEpochMilliseconds();

        expect(QueueValueDomain.endsByLatestStorableTime(now, latestMs - now)).toBe(true);
        expect(QueueValueDomain.endsByLatestStorableTime(now, latestMs - now + 1)).toBe(false);
        expect(QueueValueDomain.endsByLatestStorableTime(now, latestMs)).toBe(false);
    });

    test("no wait, starting at the edge, ends by it; a wait starting before 1970 is counted from there", () =>
    {
        expect(QueueValueDomain.endsByLatestStorableTime(latestMs, 0)).toBe(true);
        expect(QueueValueDomain.endsByLatestStorableTime(latestMs, 1)).toBe(false);
        expect(QueueValueDomain.endsByLatestStorableTime(-1_000, latestMs + 1_000)).toBe(true);
    });

    test("a wait of no number ends by nothing, so it can never pass as storable", () =>
    {
        expect(QueueValueDomain.endsByLatestStorableTime(0, Number.NaN)).toBe(false);
        expect(QueueValueDomain.endsByLatestStorableTime(0, Number.POSITIVE_INFINITY)).toBe(false);
        expect(QueueValueDomain.endsByLatestStorableTime(0, Number.MAX_VALUE)).toBe(false);
    });
});
