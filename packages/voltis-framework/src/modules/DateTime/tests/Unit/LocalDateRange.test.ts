import { describe, expect, test } from "bun:test";

import { Duration, Instant, LocalDate, LocalDateTime } from "voltis/datetime";
import type { IanaTimeZone } from "voltis/datetime";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";

/**
 * A `LocalDate` lies within the dates of `Instant.EARLIEST` and
 * `Instant.LATEST`, -271821-04-20 to +275760-09-13, wherever it is built.
 * Regression: its real range was an accident of how Luxon counted a
 * month's days from its first day, so it ran by whole months instead
 * (May -271821 to September 275760), accepting days past the latest
 * Instant and refusing days within the earliest one's month, and a date
 * past it was refused with a RangeError naming Luxon rather than the range.
 */

const UTC = "UTC" as IanaTimeZone;

/** The constructor's own refusal, as opposed to the field checks before it. */
const RANGE_REFUSAL = "A LocalDate must lie within -271821-04-20 to +275760-09-13";

function refusalOf(build: () => unknown): unknown
{
    try
    {
        build();

        return null;
    }
    catch (thrown)
    {
        return thrown;
    }
}

function expectRangeRefusal(build: () => unknown): RangeError
{
    const refusal = refusalOf(build);

    expect(refusal).toBeInstanceOf(RangeError);
    expect((refusal as RangeError).message).toContain(RANGE_REFUSAL);
    expect((refusal as RangeError).message).not.toContain("Luxon");

    return refusal as RangeError;
}

function expectArithmeticRefusal(build: () => unknown, operation: string): void
{
    const refusal = refusalOf(build);

    expect(refusal).toBeInstanceOf(RangeError);
    expect((refusal as RangeError).message).toContain(`LocalDate.${operation}`);
    expect((refusal as RangeError).message).toContain("lands outside the range a LocalDate holds");
}

describe("LocalDate.MIN and LocalDate.MAX — the dates of the earliest and latest Instant", () =>
{
    test("MAX's start of day in UTC is Instant.LATEST, and MIN's is Instant.EARLIEST", () =>
    {
        expect(LocalDate.MAX.atStartOfDay(UTC).toInstant().equals(Instant.LATEST)).toBe(true);
        expect(LocalDate.MIN.atStartOfDay(UTC).toInstant().equals(Instant.EARLIEST)).toBe(true);
    });

    test("each round-trips through its own ISO text", () =>
    {
        expect(LocalDate.parse(LocalDate.MIN.toIso()).equals(LocalDate.MIN)).toBe(true);
        expect(LocalDate.parse(LocalDate.MAX.toIso()).equals(LocalDate.MAX)).toBe(true);
    });
});

describe("LocalDate.of — refused one day past either end", () =>
{
    test("each end itself is accepted", () =>
    {
        expect(LocalDate.of(-271_821, 4, 20).equals(LocalDate.MIN)).toBe(true);
        expect(LocalDate.of(275_760, 9, 13).equals(LocalDate.MAX)).toBe(true);
    });

    test("a day past either end is refused by the range check, naming the range and the date", () =>
    {
        const pastLatest = expectRangeRefusal(() => LocalDate.of(275_760, 9, 14));

        expect(pastLatest.message).toContain("received 275760-9-14");
        expectRangeRefusal(() => LocalDate.of(-271_821, 4, 19));
    });

    test("the rest of September 275760, once accepted, is refused", () =>
    {
        expectRangeRefusal(() => LocalDate.of(275_760, 9, 30));
    });

    test("the earliest Instant's own month, once refused from its first day, is accepted from the 20th", () =>
    {
        expect(LocalDate.of(-271_821, 4, 25).toIso()).toBe("-271821-04-25");
        expect(LocalDate.of(-271_821, 4, 25).endOfMonth().toIso()).toBe("-271821-04-30");
        expectRangeRefusal(() => LocalDate.of(-271_821, 4, 25).startOfMonth());
    });

    test("a year far past the range is refused by the range check, not by Luxon", () =>
    {
        expectRangeRefusal(() => LocalDate.of(275_761, 1, 1));
        expectRangeRefusal(() => LocalDate.of(1_000_000_000, 1, 1));
        expectRangeRefusal(() => LocalDate.of(-1_000_000_000, 1, 1));
    });

    test("the field checks still come first: a fraction, a bad month and a missing day keep their own messages", () =>
    {
        for (const [build, phrase] of [
            [() => LocalDate.of(275_760.5, 1, 1), "requires integer year/month/day"],
            [() => LocalDate.of(275_761, 13, 1), "month must be between 1 and 12"],
            [() => LocalDate.of(275_761, 2, 30), "does not exist in 275761-02"],
        ] as const)
        {
            const refusal = refusalOf(build) as RangeError;

            expect(refusal).toBeInstanceOf(RangeError);
            expect(refusal.message).toContain(phrase);
            expect(refusal.message).not.toContain(RANGE_REFUSAL);
        }
    });

    test("the days of a month are counted by the Gregorian rule at any year, years before 1 included", () =>
    {
        expect(LocalDate.of(0, 2, 29).toIso()).toBe("0000-02-29");
        expect(LocalDate.of(-400, 2, 29).toIso()).toBe("-0400-02-29");
        expect(() => LocalDate.of(-100, 2, 29)).toThrow("that month has 28 days");
        expect(LocalDate.of(275_760, 2, 29).toIso()).toBe("275760-02-29");
    });
});

describe("LocalDate.tryParse — a date past the range is an error, never a LocalDate", () =>
{
    test("each end parses", () =>
    {
        expect(LocalDate.parse("-271821-04-20").equals(LocalDate.MIN)).toBe(true);
        expect(LocalDate.parse("275760-09-13").equals(LocalDate.MAX)).toBe(true);
    });

    test("a day past either end is an InvalidIsoStringError carrying the range refusal", () =>
    {
        for (const text of ["275760-09-14", "-271821-04-19", "300000-01-01"])
        {
            const result = LocalDate.tryParse(text);

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(InvalidIsoStringError);
                expect(result.error.message).toContain(RANGE_REFUSAL);
            }
        }
    });
});

describe("LocalDate arithmetic — it cannot leave the range", () =>
{
    test("a day, week, month or year past the latest date is refused, naming the arithmetic and its start", () =>
    {
        expectArithmeticRefusal(() => LocalDate.MAX.plusDays(1), "plusDays(1) from 275760-09-13");
        expectArithmeticRefusal(() => LocalDate.MAX.plusWeeks(1), "plusDays(7)");
        expectArithmeticRefusal(() => LocalDate.MAX.plusMonths(1), "plusMonths(1)");
        expectArithmeticRefusal(() => LocalDate.MAX.plusYears(1), "plusYears(1)");
        expectArithmeticRefusal(() => LocalDate.MAX.plus(Duration.of({ days: 1 })), "plusDays(1)");
    });

    test("a step back past the earliest date is refused the same way", () =>
    {
        expectArithmeticRefusal(() => LocalDate.MIN.plusDays(-1), "plusDays(-1) from -271821-04-20");
        expectArithmeticRefusal(() => LocalDate.MIN.minus(Duration.of({ days: 1 })), "plusDays(-1)");
    });

    test("a month that lands past the latest date, though its month is the latest month, is refused", () =>
    {
        expectArithmeticRefusal(() => LocalDate.of(275_760, 8, 31).plusMonths(1), "plusMonths(1) from 275760-08-31");
    });

    test("arithmetic that ends on an end is accepted", () =>
    {
        expect(LocalDate.MAX.plusDays(-1).plusDays(1).equals(LocalDate.MAX)).toBe(true);
        expect(LocalDate.MIN.plusDays(1).plusDays(-1).equals(LocalDate.MIN)).toBe(true);
    });

    test("the month's and the year's own ends are refused where they lie past the range", () =>
    {
        expectRangeRefusal(() => LocalDate.MAX.endOfMonth());
        expectRangeRefusal(() => LocalDate.MAX.endOfYear());
        expectRangeRefusal(() => LocalDate.MIN.startOfYear());
    });
});

describe("LocalDateTime — built on a LocalDate, so bound by the same dates", () =>
{
    test("a date-time on a day past the range is refused, from of() and from tryParse()", () =>
    {
        expectRangeRefusal(() => LocalDateTime.of(275_760, 9, 14, 0, 0, 0, 0));

        const parsed = LocalDateTime.tryParse("275760-09-14T00:00:00");

        expect(parsed.isError()).toBe(true);
    });

    test("the last moment of the latest date is a LocalDateTime, though no Instant holds it in UTC", () =>
    {
        const lastMoment = LocalDateTime.of(275_760, 9, 13, 23, 59, 59, 999);

        expect(lastMoment.toIso({ precision: IsoPrecision.Milliseconds })).toBe("275760-09-13T23:59:59.999");
        expect(() => lastMoment.atZone(UTC)).toThrow(RangeError);
    });
});

describe("a time whose wall-clock reading in a zone leaves the range — a RangeError, never blamed on the zone", () =>
{
    // Regression: Luxon marks such a reading invalid, and the adapter took
    // every invalid reading for an unknown zone, so a real zone was
    // reported with InvalidZoneError as "not a recognised IANA time zone".

    test("the latest Instant read in a zone ahead of UTC is refused as out of range", () =>
    {
        const refusal = refusalOf(() => Instant.LATEST.atZone("Pacific/Kiritimati" as IanaTimeZone)) as Error;

        expect(refusal).toBeInstanceOf(RangeError);
        expect(refusal.message).toContain("cannot be read in the zone 'Pacific/Kiritimati'");
        expect(refusal.message).not.toContain("not a recognised IANA time zone");
    });

    test("the earliest Instant read in a zone behind UTC is refused the same way", () =>
    {
        const refusal = refusalOf(() => Instant.EARLIEST.atZone("Etc/GMT+12" as IanaTimeZone)) as Error;

        expect(refusal).toBeInstanceOf(RangeError);
        expect(refusal.message).toContain("cannot be read in the zone 'Etc/GMT+12'");
    });

    test("the last moment of the latest date read in UTC is refused the same way", () =>
    {
        const refusal = refusalOf(() => LocalDateTime.of(275_760, 9, 13, 23, 59, 59, 999).atZone(UTC)) as Error;

        expect(refusal).toBeInstanceOf(RangeError);
        expect(refusal.message).toContain("cannot be read in the zone 'UTC'");
    });

    test("a zone that does not exist is still an InvalidZoneError", () =>
    {
        const refusal = refusalOf(() => Instant.EPOCH.atZone("Nowhere/Fake" as IanaTimeZone)) as Error;

        expect(refusal?.constructor.name).toBe("InvalidZoneError");
    });

    test("the latest Instant read in UTC, and in a zone behind it, is a time", () =>
    {
        expect(Instant.LATEST.atZone(UTC).toInstant().equals(Instant.LATEST)).toBe(true);
        expect(Instant.LATEST.atZone("Etc/GMT+12" as IanaTimeZone).toInstant().equals(Instant.LATEST)).toBe(true);
    });
});
