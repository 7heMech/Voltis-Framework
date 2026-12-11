import { describe, expect, test } from "bun:test";

import { Duration, Instant } from "voltis/datetime";
import { InvalidIsoStringError } from "#voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { LuxonAdapter } from "#voltis/modules/DateTime/Internal/LuxonAdapter";
import { IsoPrecision } from "#voltis/modules/DateTime/Types/IsoPrecision";

/**
 * An `Instant` lies within the range of a JavaScript date, ±8.64e15
 * epoch milliseconds, wherever it is built. Regression: one past it
 * could be built (`plus()`, `fromEpochMilliseconds()`, a parsed year
 * past 275760), and then wrote itself as an EMPTY STRING through
 * `toIso()`, `toJSON()` and `toString()` — a bind to Postgres of that
 * empty string, or a log line naming no time, rather than a failure.
 */

const RANGE_LIMIT_MS = 8_640_000_000_000_000;

/** The constructor's own refusal, as opposed to the finite-number check before it. */
const RANGE_REFUSAL = "An Instant must lie between";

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

function expectRangeRefusal(build: () => unknown): void
{
    const refusal = refusalOf(build);

    expect(refusal).toBeInstanceOf(RangeError);
    expect((refusal as RangeError).message).toContain(RANGE_REFUSAL);
}

describe("Instant.EARLIEST and Instant.LATEST — the two ends of the range", () =>
{
    test("they are the ends of a JavaScript date's range, written in ISO 8601's expanded-year form", () =>
    {
        expect(Instant.EARLIEST.toEpochMilliseconds()).toBe(-RANGE_LIMIT_MS);
        expect(Instant.LATEST.toEpochMilliseconds()).toBe(RANGE_LIMIT_MS);
        expect(Instant.EARLIEST.toIso({ precision: IsoPrecision.Milliseconds })).toBe("-271821-04-20T00:00:00.000Z");
        expect(Instant.LATEST.toIso({ precision: IsoPrecision.Milliseconds })).toBe("+275760-09-13T00:00:00.000Z");
    });

    test("each end round-trips through its own ISO text, and through a native Date", () =>
    {
        for (const end of [Instant.EARLIEST, Instant.LATEST])
        {
            const isoText = end.toIso({ precision: IsoPrecision.Milliseconds });

            expect(Instant.fromIso(isoText).equals(end)).toBe(true);
            expect(end.toDate().getTime()).toBe(end.toEpochMilliseconds());
            expect(Instant.fromDate(end.toDate()).equals(end)).toBe(true);
        }
    });

    test("they order around the epoch", () =>
    {
        expect(Instant.EARLIEST.isBefore(Instant.EPOCH)).toBe(true);
        expect(Instant.LATEST.isAfter(Instant.EPOCH)).toBe(true);
    });
});

describe("Instant.fromEpochMilliseconds — refused one past either end", () =>
{
    test("each end itself is accepted", () =>
    {
        expect(Instant.fromEpochMilliseconds(RANGE_LIMIT_MS).equals(Instant.LATEST)).toBe(true);
        expect(Instant.fromEpochMilliseconds(-RANGE_LIMIT_MS).equals(Instant.EARLIEST)).toBe(true);
    });

    test("one millisecond past either end is refused by the range check, naming the range", () =>
    {
        expectRangeRefusal(() => Instant.fromEpochMilliseconds(RANGE_LIMIT_MS + 1));
        expectRangeRefusal(() => Instant.fromEpochMilliseconds(-RANGE_LIMIT_MS - 1));

        const refusal = refusalOf(() => Instant.fromEpochMilliseconds(RANGE_LIMIT_MS + 1)) as RangeError;

        expect(refusal.message).toContain("-271821-04-20T00:00:00Z to +275760-09-13T00:00:00Z");
        expect(refusal.message).toContain(`received ${RANGE_LIMIT_MS + 1}`);
    });

    test("the largest safe integer is refused by the range check, not let through as a valid number", () =>
    {
        expectRangeRefusal(() => Instant.fromEpochMilliseconds(Number.MAX_SAFE_INTEGER));
        expectRangeRefusal(() => Instant.fromEpochMilliseconds(Number.MIN_SAFE_INTEGER));
    });

    test("NaN and the infinities are still refused by the finite-number check, which comes first", () =>
    {
        for (const notFinite of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
        {
            const refusal = refusalOf(() => Instant.fromEpochMilliseconds(notFinite));

            expect(refusal).toBeInstanceOf(RangeError);
            expect((refusal as RangeError).message).toContain("must be a finite number");
            expect((refusal as RangeError).message).not.toContain(RANGE_REFUSAL);
        }
    });

    test("negative zero is the epoch", () =>
    {
        expect(Instant.fromEpochMilliseconds(-0).toIso({ precision: IsoPrecision.Milliseconds }))
            .toBe("1970-01-01T00:00:00.000Z");
    });
});

describe("Instant.fromEpochSeconds — the same range, counted in seconds", () =>
{
    test("each end is accepted, and a millisecond past one is refused", () =>
    {
        expect(Instant.fromEpochSeconds(RANGE_LIMIT_MS / 1_000).equals(Instant.LATEST)).toBe(true);
        expect(Instant.fromEpochSeconds(-RANGE_LIMIT_MS / 1_000).equals(Instant.EARLIEST)).toBe(true);
        expectRangeRefusal(() => Instant.fromEpochSeconds(RANGE_LIMIT_MS / 1_000 + 0.001));
        expectRangeRefusal(() => Instant.fromEpochSeconds(-RANGE_LIMIT_MS / 1_000 - 0.001));
    });
});

describe("plus() and minus() — arithmetic cannot leave the range", () =>
{
    test("a millisecond past either end is refused", () =>
    {
        expectRangeRefusal(() => Instant.LATEST.plus(Duration.ofMilliseconds(1)));
        expectRangeRefusal(() => Instant.EARLIEST.minus(Duration.ofMilliseconds(1)));
        expectRangeRefusal(() => Instant.EARLIEST.plus(Duration.ofMilliseconds(-1)));
    });

    test("a step back from an end and then forward again lands on the end itself", () =>
    {
        const almostLatest = Instant.LATEST.minus(Duration.ofMilliseconds(1));

        expect(almostLatest.plus(Duration.ofMilliseconds(1)).equals(Instant.LATEST)).toBe(true);
    });

    test("a duration longer than the whole range is refused from the epoch, in either direction", () =>
    {
        const longerThanTheRange = Duration.ofMilliseconds(RANGE_LIMIT_MS + 1);

        expectRangeRefusal(() => Instant.EPOCH.plus(longerThanTheRange));
        expectRangeRefusal(() => Instant.EPOCH.minus(longerThanTheRange));
    });
});

describe("Instant.tryFromIso — a time past the range is an error, never an Instant", () =>
{
    test("the latest instant's text, signed or unsigned, parses to Instant.LATEST", () =>
    {
        expect(Instant.fromIso("+275760-09-13T00:00:00.000Z").equals(Instant.LATEST)).toBe(true);
        expect(Instant.fromIso("275760-09-13T00:00:00.000Z").equals(Instant.LATEST)).toBe(true);
        expect(Instant.fromIso("-271821-04-20T00:00:00.000Z").equals(Instant.EARLIEST)).toBe(true);
    });

    test("a millisecond past the latest instant is an InvalidIsoStringError naming the range", () =>
    {
        const result = Instant.tryFromIso("275760-09-13T00:00:00.001Z");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidIsoStringError);
            expect(result.error.message).toContain("It lies outside the range an Instant holds");
        }
    });

    test("an offset that carries a time within the range's calendar past its end is refused the same way", () =>
    {
        // The wall-clock text is LATEST itself; the -00:01 offset puts
        // the instant a minute after it.
        const result = Instant.tryFromIso("275760-09-13T00:00:00.000-00:01");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error.message).toContain("It lies outside the range an Instant holds");
        }
    });

    test("a year the date arithmetic cannot hold at all is refused, rather than parsed to NaN", () =>
    {
        const result = Instant.tryFromIso("300000-01-01T00:00:00Z");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error.message).toContain("It lies outside the range an Instant holds");
        }
    });

    test("fromIso throws the same error rather than returning an Instant", () =>
    {
        expect(() => Instant.fromIso("300000-01-01T00:00:00Z")).toThrow(InvalidIsoStringError);
    });
});

describe("LuxonAdapter.formatInstantIso — no empty string for a time it cannot write", () =>
{
    test("a time past the range is refused at both precisions, naming the epoch milliseconds", () =>
    {
        // A whole second past the end: second precision floors to whole
        // seconds before it writes, so a millisecond past would floor
        // back onto the end itself.
        const pastTheEndMs = RANGE_LIMIT_MS + 1_000;

        for (const precision of [IsoPrecision.Milliseconds, IsoPrecision.Seconds])
        {
            const refusal = refusalOf(() => LuxonAdapter.formatInstantIso(pastTheEndMs, precision));

            expect(refusal).toBeInstanceOf(RangeError);
            expect((refusal as RangeError).message).toContain(`epoch milliseconds cannot be written as ISO 8601`);
        }
    });

    test("each end of the range is written", () =>
    {
        expect(LuxonAdapter.formatInstantIso(RANGE_LIMIT_MS, IsoPrecision.Seconds)).toBe("+275760-09-13T00:00:00Z");
        expect(LuxonAdapter.formatInstantIso(-RANGE_LIMIT_MS, IsoPrecision.Seconds)).toBe("-271821-04-20T00:00:00Z");
    });
});
