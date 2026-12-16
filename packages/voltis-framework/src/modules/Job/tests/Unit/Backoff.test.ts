import { describe, expect, test } from "bun:test";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { InvalidBackoffError } from "#voltis/modules/Job/Errors/InvalidBackoffError";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `Backoff` says how long a job waits before its next attempt: the same
 * each time (`fixed()`), or doubling after each failed attempt up to a
 * ceiling (`exponential()`). Every wait has a fixed length, so a
 * duration in months or years is refused, and a wait becomes a date on
 * the queued job's row rather than a timer, so it has no upper bound. A
 * backoff is stored on the row as plain data and rebuilt from it, every
 * field checked, and is recognised by a brand rather than its class,
 * since a config file may build one from another bundle copy of the
 * framework.
 */

/**
 * A Duration as another bundle copy's class looks here: the two methods
 * a backoff reads, and no class in common with this copy's `Duration`.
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

function refusalOf(work: () => unknown): InvalidBackoffError
{
    const refusal = FailureCapture.thrown(work, InvalidBackoffError);

    expect(refusal.code).toBe("job-backoff-invalid");

    return refusal;
}

function millisecondsOf(backoff: Backoff, attempt: number): number
{
    return backoff.delayForAttempt(attempt).toMilliseconds();
}

const THIRTY_SECONDS_UP_TO_AN_HOUR = Backoff.exponential({ from: Duration.ofSeconds(30), upTo: Duration.ofHours(1) });

/** Values a caller might pass where a Duration belongs. */
const NOT_DURATIONS: readonly (readonly [string, unknown])[] = [
    ["null", null],
    ["undefined", undefined],
    ["a number of milliseconds", 5_000],
    ["ISO 8601 text", "PT5M"],
    ["a plain object", {}],
    // Regression: only hasCalendarUnits() was checked, so this reached
    // toMilliseconds() and failed as a bare TypeError.
    ["an object with hasCalendarUnits() and no toMilliseconds()", { hasCalendarUnits: () => false }],
    ["an object with toMilliseconds() and no hasCalendarUnits()", { toMilliseconds: () => 1_000 }],
];

/** Durations with a length a backoff cannot honour, each refused by the whole-milliseconds rule. */
const UNHONOURABLE_LENGTHS: readonly (readonly [string, Duration])[] = [
    ["a negative wait", Duration.ofSeconds(-1)],
    ["a fraction of a millisecond", Duration.ofMilliseconds(1.5)],
    ["a wait past 2^53 milliseconds", Duration.ofMilliseconds(2 ** 53)],
    ["a wait of a million million days", Duration.ofDays(1e12)],
];

describe("Backoff.fixed()", () =>
{
    test("waits the same before every attempt, the first and the millionth alike", () =>
    {
        const backoff = Backoff.fixed(Duration.ofMinutes(5));

        for (const attempt of [1, 2, 3, 1_000_000, Number.MAX_SAFE_INTEGER])
        {
            expect(millisecondsOf(backoff, attempt)).toBe(300_000);
        }
    });

    test("a wait of zero retries at once", () =>
    {
        expect(millisecondsOf(Backoff.fixed(Duration.ZERO), 1)).toBe(0);
        expect(millisecondsOf(Backoff.fixed(Duration.ofMilliseconds(-0)), 4)).toBe(0);
    });

    test("the longest whole number of milliseconds a double holds exactly is a wait it honours", () =>
    {
        expect(millisecondsOf(Backoff.fixed(Duration.ofMilliseconds(Number.MAX_SAFE_INTEGER)), 1)).toBe(Number.MAX_SAFE_INTEGER);
    });

    test("delayForAttempt() hands back a Duration", () =>
    {
        expect(Backoff.fixed(Duration.ofSeconds(1)).delayForAttempt(1)).toBeInstanceOf(Duration);
    });

    for (const [label, notADuration] of NOT_DURATIONS)
    {
        test(`${label} is refused, as not a Duration`, () =>
        {
            const refusal = refusalOf(() => Backoff.fixed(notADuration as Duration));

            expect(refusal.message).toBe("Invalid backoff: every must be a Duration.");
        });
    }

    test("a wait in months or years is refused, having no fixed length", () =>
    {
        for (const calendarWait of [Duration.ofMonths(1), Duration.ofYears(1), Duration.of({ days: 1, months: 1 })])
        {
            const refusal = refusalOf(() => Backoff.fixed(calendarWait));

            expect(refusal.message).toBe("Invalid backoff: every must have a fixed length, so not months or years.");
        }
    });

    for (const [label, wait] of UNHONOURABLE_LENGTHS)
    {
        test(`${label} is refused, as not a non-negative whole number of milliseconds`, () =>
        {
            const refusal = refusalOf(() => Backoff.fixed(wait));

            expect(refusal.message).toBe("Invalid backoff: every must be a non-negative, whole number of milliseconds.");
        });
    }
});

describe("Backoff.exponential()", () =>
{
    test("waits `from` after the first failed attempt and doubles after each one, stopping at `upTo`", () =>
    {
        const waitsInSeconds = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((attempt) => millisecondsOf(THIRTY_SECONDS_UP_TO_AN_HOUR, attempt) / 1_000);

        // 30 × 2^7 = 3,840 seconds would pass the hour, so the eighth wait is the hour itself.
        expect(waitsInSeconds).toEqual([30, 60, 120, 240, 480, 960, 1_920, 3_600, 3_600]);
    });

    test("a huge attempt number gives the ceiling exactly, never Infinity or NaN, however far the doubling overflows", () =>
    {
        // 2^1023 × 30,000 already overflows to Infinity; 2^1024 is Infinity on its own.
        for (const attempt of [60, 1_000, 1_024, 1_025, 100_000, Number.MAX_SAFE_INTEGER])
        {
            expect(millisecondsOf(THIRTY_SECONDS_UP_TO_AN_HOUR, attempt)).toBe(3_600_000);
        }
    });

    test("a ceiling at the largest safe number of milliseconds is reached, and held, past the safe range", () =>
    {
        const backoff = Backoff.exponential({ from: Duration.ofSeconds(1), upTo: Duration.ofMilliseconds(Number.MAX_SAFE_INTEGER) });

        expect(millisecondsOf(backoff, 1)).toBe(1_000);
        expect(millisecondsOf(backoff, 44)).toBe(1_000 * 2 ** 43);
        expect(millisecondsOf(backoff, 60)).toBe(Number.MAX_SAFE_INTEGER);
        expect(millisecondsOf(backoff, Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    });

    test("`upTo` equal to `from` waits the same every time", () =>
    {
        const backoff = Backoff.exponential({ from: Duration.ofSeconds(10), upTo: Duration.ofSeconds(10) });

        expect([1, 2, 50].map((attempt) => millisecondsOf(backoff, attempt))).toEqual([10_000, 10_000, 10_000]);
    });

    test("a `from` of zero is refused, since doubling zero never grows", () =>
    {
        const refusal = refusalOf(() => Backoff.exponential({ from: Duration.ZERO, upTo: Duration.ofMinutes(1) }));

        expect(refusal.message).toBe("Invalid backoff: from must be longer than zero, since doubling zero never grows.");
    });

    test("an `upTo` shorter than `from` is refused", () =>
    {
        const refusal = refusalOf(() => Backoff.exponential({ from: Duration.ofMinutes(2), upTo: Duration.ofMinutes(1) }));

        expect(refusal.message).toBe("Invalid backoff: upTo must be at least as long as from.");
    });

    for (const [label, notADuration] of NOT_DURATIONS)
    {
        test(`${label} is refused, naming whichever of from and upTo it was given as`, () =>
        {
            expect(refusalOf(() => Backoff.exponential({ from: notADuration as Duration, upTo: Duration.ofMinutes(1) })).message)
                .toBe("Invalid backoff: from must be a Duration.");
            expect(refusalOf(() => Backoff.exponential({ from: Duration.ofMinutes(1), upTo: notADuration as Duration })).message)
                .toBe("Invalid backoff: upTo must be a Duration.");
        });
    }

    test("months or years are refused in either bound, naming the bound", () =>
    {
        expect(refusalOf(() => Backoff.exponential({ from: Duration.ofMonths(1), upTo: Duration.ofDays(400) })).message)
            .toBe("Invalid backoff: from must have a fixed length, so not months or years.");
        expect(refusalOf(() => Backoff.exponential({ from: Duration.ofMinutes(1), upTo: Duration.ofYears(1) })).message)
            .toBe("Invalid backoff: upTo must have a fixed length, so not months or years.");
    });

    for (const [label, wait] of UNHONOURABLE_LENGTHS)
    {
        test(`${label} is refused in either bound, naming the bound`, () =>
        {
            expect(refusalOf(() => Backoff.exponential({ from: wait, upTo: Duration.ofMinutes(1) })).message)
                .toBe("Invalid backoff: from must be a non-negative, whole number of milliseconds.");
            expect(refusalOf(() => Backoff.exponential({ from: Duration.ofSeconds(1), upTo: wait })).message)
                .toBe("Invalid backoff: upTo must be a non-negative, whole number of milliseconds.");
        });
    }
});

describe("Backoff.delayForAttempt() — the attempt number", () =>
{
    const NOT_POSITIVE_INTEGERS: readonly (readonly [string, number])[] = [
        ["zero", 0],
        ["negative zero", -0],
        ["a negative attempt", -1],
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["-Infinity", Number.NEGATIVE_INFINITY],
        ["2^53, past the safe integers", 2 ** 53],
        ["a numeric string", "2" as unknown as number],
    ];

    for (const [label, attempt] of NOT_POSITIVE_INTEGERS)
    {
        test(`${label} is refused, by a fixed backoff and an exponential one alike`, () =>
        {
            for (const backoff of [Backoff.fixed(Duration.ofSeconds(1)), THIRTY_SECONDS_UP_TO_AN_HOUR])
            {
                const refusal = refusalOf(() => backoff.delayForAttempt(attempt));

                expect(refusal.message).toBe("Invalid backoff: an attempt number must be a positive integer.");
            }
        });
    }
});

describe("Backoff as plain data — what a queued job's row stores", () =>
{
    test("each kind is stored as its own fields, in milliseconds", () =>
    {
        expect(Backoff.fixed(Duration.ofMinutes(5)).toPlainData()).toEqual({ kind: "fixed", everyMs: 300_000 });
        expect(THIRTY_SECONDS_UP_TO_AN_HOUR.toPlainData()).toEqual({ kind: "exponential", fromMs: 30_000, upToMs: 3_600_000 });
    });

    test("both kinds come back from the row's data, through JSON, waiting exactly as they did", () =>
    {
        for (const backoff of [Backoff.fixed(Duration.ofSeconds(45)), Backoff.fixed(Duration.ZERO), THIRTY_SECONDS_UP_TO_AN_HOUR])
        {
            const stored: unknown = JSON.parse(JSON.stringify(backoff.toPlainData()));
            const rebuilt = Backoff.fromPlainData(stored);

            expect(rebuilt.toPlainData()).toEqual(backoff.toPlainData());
            expect([1, 2, 8, 1_000].map((attempt) => millisecondsOf(rebuilt, attempt)))
                .toEqual([1, 2, 8, 1_000].map((attempt) => millisecondsOf(backoff, attempt)));
        }
    });

    test("a rebuilt backoff keeps only the fields its kind has, whatever else the row held", () =>
    {
        const rebuilt = Backoff.fromPlainData({ kind: "fixed", everyMs: 5, fromMs: 10, extra: "ignored" });

        expect(rebuilt.toPlainData()).toEqual({ kind: "fixed", everyMs: 5 });
    });

    test("a backoff that went through JSON as itself carries no brand, so only fromPlainData() makes it one again", () =>
    {
        const throughJson: unknown = JSON.parse(JSON.stringify(Backoff.fixed(Duration.ofSeconds(1))));

        expect(Backoff.isBackoff(throughJson)).toBe(false);
    });

    const NOT_OBJECTS: readonly (readonly [string, unknown])[] = [
        ["null", null],
        ["undefined", undefined],
        ["a kind's name alone", "fixed"],
        ["a number", 5],
        ["a boolean", true],
    ];

    for (const [label, stored] of NOT_OBJECTS)
    {
        test(`stored data that is ${label} is refused as not an object`, () =>
        {
            expect(refusalOf(() => Backoff.fromPlainData(stored)).message).toBe("Invalid backoff: the stored backoff is not an object.");
        });
    }

    const UNKNOWN_KINDS: readonly (readonly [string, unknown])[] = [
        ["an empty object", {}],
        ["an array", [{ kind: "fixed", everyMs: 1 }]],
        ["a kind this code does not know", { kind: "linear", everyMs: 1 }],
        ["a kind in the wrong case", { kind: "FIXED", everyMs: 1 }],
        ["a kind that is null", { kind: null }],
    ];

    for (const [label, stored] of UNKNOWN_KINDS)
    {
        test(`stored data that is ${label} is refused as an unknown kind`, () =>
        {
            expect(refusalOf(() => Backoff.fromPlainData(stored)).message).toBe("Invalid backoff: the stored backoff has an unknown kind.");
        });
    }

    const NOT_STORABLE_MILLISECONDS: readonly (readonly [string, unknown])[] = [
        ["missing", undefined],
        ["null", null],
        ["a numeric string", "1000"],
        ["negative", -1],
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["2^53", 2 ** 53],
    ];

    for (const [label, milliseconds] of NOT_STORABLE_MILLISECONDS)
    {
        test(`a stored wait that is ${label} is refused, naming the field it was found in`, () =>
        {
            expect(refusalOf(() => Backoff.fromPlainData({ kind: "fixed", everyMs: milliseconds })).message)
                .toBe("Invalid backoff: the stored everyMs is not a non-negative, whole number of milliseconds.");
            expect(refusalOf(() => Backoff.fromPlainData({ kind: "exponential", fromMs: milliseconds, upToMs: 60_000 })).message)
                .toBe("Invalid backoff: the stored fromMs is not a non-negative, whole number of milliseconds.");
            expect(refusalOf(() => Backoff.fromPlainData({ kind: "exponential", fromMs: 1_000, upToMs: milliseconds })).message)
                .toBe("Invalid backoff: the stored upToMs is not a non-negative, whole number of milliseconds.");
        });
    }

    test("stored exponential bounds a constructed backoff could never have are refused as out of order", () =>
    {
        for (const stored of [{ kind: "exponential", fromMs: 0, upToMs: 60_000 }, { kind: "exponential", fromMs: 2_000, upToMs: 1_000 }])
        {
            expect(refusalOf(() => Backoff.fromPlainData(stored)).message).toBe("Invalid backoff: the stored exponential backoff's bounds are out of order.");
        }
    });
});

describe("Backoff.isBackoff() — recognised by its brand, from any bundle copy", () =>
{
    test("the brand is a Symbol.for key, so every bundle copy of the framework reads the same one", () =>
    {
        const brand: symbol = JobProtocol.BACKOFF_BRAND;

        expect(brand).toBe(Symbol.for("voltis.framework.JobProtocol.backoff"));
        expect(Reflect.get(Backoff.fixed(Duration.ofSeconds(1)), Symbol.for("voltis.framework.JobProtocol.backoff"))).toBe(true);
    });

    test("a backoff from this copy is one", () =>
    {
        expect(Backoff.isBackoff(Backoff.fixed(Duration.ofSeconds(1)))).toBe(true);
        expect(Backoff.isBackoff(THIRTY_SECONDS_UP_TO_AN_HOUR)).toBe(true);
    });

    test("an object carrying the brand is one, as a backoff built by another bundle copy is, with no class in common", () =>
    {
        const fromAnotherCopy = { [Symbol.for("voltis.framework.JobProtocol.backoff")]: true };

        expect(fromAnotherCopy instanceof Backoff).toBe(false);
        expect(Backoff.isBackoff(fromAnotherCopy)).toBe(true);
    });

    test("a Duration from another bundle copy is judged by its shape, so a backoff can be built from one", () =>
    {
        expect(foreignDuration(20_000) instanceof Duration).toBe(false);
        expect(millisecondsOf(Backoff.fixed(foreignDuration(20_000)), 1)).toBe(20_000);
        expect(millisecondsOf(Backoff.exponential({ from: foreignDuration(20_000), upTo: foreignDuration(60_000) }), 3)).toBe(60_000);
        expect(refusalOf(() => Backoff.fixed(foreignDuration(0, true))).message).toBe("Invalid backoff: every must have a fixed length, so not months or years.");
        expect(refusalOf(() => Backoff.fixed(foreignDuration(Number.NaN))).message).toBe("Invalid backoff: every must be a non-negative, whole number of milliseconds.");
    });

    test("anything but an object with the brand set to true is not a backoff: its plain data, a look-alike, the class, a branded function", () =>
    {
        const notBackoffs: readonly unknown[] = [
            null,
            undefined,
            1,
            "fixed",
            { kind: "fixed", everyMs: 1 },
            { [Symbol.for("voltis.framework.JobProtocol.backoff")]: "true" },
            { [Symbol.for("voltis.framework.JobProtocol.backoff")]: 1 },
            { [Symbol("voltis.framework.JobProtocol.backoff")]: true },
            Backoff,
            Object.assign(function(): void {}, { [Symbol.for("voltis.framework.JobProtocol.backoff")]: true }),
            Duration.ofSeconds(1),
        ];

        for (const candidate of notBackoffs)
        {
            expect(Backoff.isBackoff(candidate)).toBe(false);
        }
    });
});
