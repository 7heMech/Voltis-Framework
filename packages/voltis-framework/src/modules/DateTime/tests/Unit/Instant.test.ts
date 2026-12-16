import { describe, expect, test } from "bun:test";

import { Instant } from "voltis/datetime";
import { InvalidIsoStringError } from "#voltis/modules/DateTime/Errors/InvalidIsoStringError";

describe("Instant.tryFromIso — field range validation", () =>
{
    // Regression: `IsoParser.parseInstant` calendar-validates the date
    // portion but does NOT range-check the time fields. `Date.UTC`
    // (called inside `LuxonAdapter.assembleUtcEpochMilliseconds`)
    // silently *normalises* out-of-range values — `hour=25` becomes
    // the next day at 01:00 — producing a wrong-but-plausible epoch
    // and breaking the Result contract via corruption rather than a
    // thrown error. The bug is especially insidious because the
    // returned Instant is fully valid in shape: it just represents the
    // wrong moment in time. This block pins the contract: regex-valid
    // but field-invalid inputs must surface as `Result.error`.

    test("rejects hour 25 — does not silently normalise to the next day", () =>
    {
        const result = Instant.tryFromIso("2024-01-01T25:00:00Z");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidIsoStringError);
        }
    });

    test("rejects minute 60", () =>
    {
        const result = Instant.tryFromIso("2024-01-01T00:60:00Z");

        expect(result.isError()).toBe(true);
    });

    test("rejects second 60", () =>
    {
        const result = Instant.tryFromIso("2024-01-01T00:00:60Z");

        expect(result.isError()).toBe(true);
    });

    test("rejects month 13 via the date portion's calendar check", () =>
    {
        // Already caught by IsoParser.parseLocalDate, but pinning the
        // behaviour at the boundary guards against parser refactors.
        const result = Instant.tryFromIso("2024-13-01T00:00:00Z");

        expect(result.isError()).toBe(true);
    });

    test("accepts the valid upper boundary 23:59:59.999 with offset", () =>
    {
        const result = Instant.tryFromIso("2024-05-09T23:59:59.999+01:00");

        expect(result.isOk()).toBe(true);
    });

    test("the error message identifies which time field is out of range", () =>
    {
        const result = Instant.tryFromIso("2024-01-01T25:00:00Z");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error.message).toContain("hour");
            expect(result.error.message).toContain("25");
        }
    });

    test("the resulting epoch is never silently normalised — value matches input", () =>
    {
        // Positive-path sanity: confirm that a valid input still
        // produces the correct epoch. If a future refactor breaks
        // the time-field path, this test catches the corruption.
        const result = Instant.tryFromIso("2024-01-01T12:00:00Z");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            // 2024-01-01T12:00:00Z = epoch ms 1704110400000
            expect(result.value.toEpochMilliseconds()).toBe(1704110400000);
        }
    });
});

describe("Instant.tryFromIso — year 0-99 round-trip (Date.UTC two-digit-year quirk)", () =>
{
    // Regression: `Date.UTC(year, ...)` silently rewrites any `year` in
    // 0..99 to `1900 + year` for backwards compatibility with legacy
    // JS. Before `LuxonAdapter.assembleUtcEpochMilliseconds` learned
    // about the quirk, `Instant.fromIso("0001-11-06T08:49:37Z")`
    // silently landed in 1901-11-06 — the parser accepted the input,
    // the regex matched, the calendar validation passed, and the
    // returned Instant was 1900 years off. The same corruption hit
    // every other adapter caller (HttpDateParser, ZonedDateTime field
    // assembly, etc.) so the fix lives in the adapter; these tests
    // pin the user-visible round-trip from the `Instant.fromIso`
    // boundary so a regression in the adapter shows up here loudly.
    //
    // `setUTCFullYear` carries no two-digit-year heuristic — it
    // accepts the literal numeric year for years <100 — so the
    // adapter detects the 0..99 band and constructs through that
    // path instead.

    test("year 0001 parses to year 1, not 1901", () =>
    {
        // 1901 was the silent corruption target before the fix:
        // `Date.UTC(1, 10, 6, 8, 49, 37)` returns 1901-11-06.
        const instant = Instant.fromIso("0001-11-06T08:49:37Z");
        const reconstructed = new Date(instant.toEpochMilliseconds()).toISOString();
        expect(reconstructed).toBe("0001-11-06T08:49:37.000Z");
    });

    test("year 0099 parses to year 99, not 1999 (upper end of the quirk band)", () =>
    {
        // The 0-99 quirk band — the maximum year the legacy
        // Date.UTC rewrite affects. After year 100 the call is
        // already correct without intervention.
        const instant = Instant.fromIso("0099-11-06T08:49:37Z");
        const reconstructed = new Date(instant.toEpochMilliseconds()).toISOString();
        expect(reconstructed).toBe("0099-11-06T08:49:37.000Z");
    });

    test("year 0100 is unaffected — passes straight through the standard Date.UTC path", () =>
    {
        // The boundary just past the quirk band. Pinning this side
        // guards against a regression that over-broadens the fix to
        // years >=100 and accidentally changes the path for the
        // overwhelmingly common case.
        const instant = Instant.fromIso("0100-11-06T08:49:37Z");
        const reconstructed = new Date(instant.toEpochMilliseconds()).toISOString();
        expect(reconstructed).toBe("0100-11-06T08:49:37.000Z");
    });

    test("year 1994 (canonical modern year) is unaffected", () =>
    {
        // Sanity pin: the modern path must keep producing the same
        // epoch as before the fix.
        const instant = Instant.fromIso("1994-11-06T08:49:37Z");
        expect(instant.toEpochMilliseconds()).toBe(Date.UTC(1994, 10, 6, 8, 49, 37));
    });
});

describe("Instant.fromIso — throwing variant", () =>
{
    test("throws InvalidIsoStringError on a regex-valid but field-invalid input", () =>
    {
        expect(() => Instant.fromIso("2024-01-01T25:00:00Z")).toThrow(InvalidIsoStringError);
    });

    test("still parses a valid ISO instant successfully", () =>
    {
        const instant = Instant.fromIso("2024-05-09T13:45:30.500Z");

        expect(instant.toIso({ precision: "milliseconds" })).toBe("2024-05-09T13:45:30.500Z");
    });
});

describe("Instant.tryFromIso — offset range validation", () =>
{
    // Regression: the previous `IsoPatterns.instant` regex used the
    // permissive form `[+-]\d{2}:\d{2}` for the offset, which accepted
    // any two-digit hour (00-99) and any two-digit minute (00-99).
    // Impossible offsets like `+25:00` and `+99:00` slipped past the
    // shape check, the parser computed an `offsetMinutes` value from
    // the bogus hour, and the downstream `ZonedDateTime.fromInstant`
    // constructor silently dropped the offset when pinning to zone
    // `UTC`. The misconfiguration vanished without trace.
    //
    // The fix narrows the offset hour to `00-23` and the minute to
    // `00-59`, matching TC39 Temporal's cap. The largest real-world
    // zone offset is `±14:00`, so 23:59 is comfortably above any
    // legitimate value while still being a clean alignment with the
    // spec.

    describe("valid offset boundaries are accepted", () =>
    {
        test("'+14:00' (Pacific/Kiritimati — the largest real IANA offset) is accepted", () =>
        {
            const result = Instant.tryFromIso("2024-05-09T10:00:00+14:00");

            expect(result.isOk()).toBe(true);
        });

        test("'-12:00' (the most-negative real offset) is accepted", () =>
        {
            const result = Instant.tryFromIso("2024-05-09T10:00:00-12:00");

            expect(result.isOk()).toBe(true);
        });

        test("'+23:59' (upper bound, just under +24) is accepted", () =>
        {
            // The cap matches TC39 Temporal's contract; pinning the
            // boundary explicitly catches any future refactor that
            // tightens or loosens it accidentally.
            const result = Instant.tryFromIso("2024-05-09T10:00:00+23:59");

            expect(result.isOk()).toBe(true);
        });

        test("'-23:59' (lower bound) is accepted", () =>
        {
            const result = Instant.tryFromIso("2024-05-09T10:00:00-23:59");

            expect(result.isOk()).toBe(true);
        });

        test("'+00:00' is accepted (equivalent to Z)", () =>
        {
            const result = Instant.tryFromIso("2024-05-09T10:00:00+00:00");

            expect(result.isOk()).toBe(true);
        });
    });

    describe("out-of-range offsets are rejected", () =>
    {
        test("rejects '+24:00' — at the cap boundary (TC39 Temporal aligned)", () =>
        {
            // Some older specs permitted +24:00 as a midnight-rollover
            // sentinel. Voltis aligns with TC39 Temporal's stricter
            // rule: the maximum is +23:59. A misconfigured environment
            // emitting +24:00 must surface loudly rather than be
            // silently clamped.
            const result = Instant.tryFromIso("2024-05-09T10:00:00+24:00");

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(InvalidIsoStringError);
            }
        });

        test("rejects '+25:00' (out-of-range hour)", () =>
        {
            // Before the fix, '+25:00' was accepted, parsed to
            // offsetMinutes=1500, then silently dropped to 0 by the
            // downstream UTC pinning. Now it rejects at the regex.
            const result = Instant.tryFromIso("2024-05-09T10:00:00+25:00");

            expect(result.isError()).toBe(true);
        });

        test("rejects '+99:00' — extreme out-of-range hour", () =>
        {
            const result = Instant.tryFromIso("2024-05-09T10:00:00+99:00");

            expect(result.isError()).toBe(true);
        });

        test("rejects '-25:00' — the same bug applies to negative offsets", () =>
        {
            const result = Instant.tryFromIso("2024-05-09T10:00:00-25:00");

            expect(result.isError()).toBe(true);
        });

        test("rejects '+14:60' — minute out of range even with a valid hour", () =>
        {
            // The minute part was equally permissive in the old
            // regex (`\d{2}` accepted 00-99). The fix narrows it
            // to `[0-5]\d` — 60+ is rejected.
            const result = Instant.tryFromIso("2024-05-09T10:00:00+14:60");

            expect(result.isError()).toBe(true);
        });

        test("rejects '+00:99' — minute deeply out of range with hour zero", () =>
        {
            const result = Instant.tryFromIso("2024-05-09T10:00:00+00:99");

            expect(result.isError()).toBe(true);
        });
    });

    describe("the resolved offset value reflects what the input actually said", () =>
    {
        test("'+14:00' produces an Instant whose computed UTC time is 14h earlier than the local fields", () =>
        {
            // 10:00 +14:00 = 20:00 UTC the day before. If the
            // parser silently dropped the offset (the old bug), the
            // Instant would equal 10:00 UTC and the test would fail.
            const instant = Instant.fromIso("2024-05-09T20:00:00+14:00");
            const utcEquivalent = Instant.fromIso("2024-05-09T06:00:00Z");

            expect(instant.toEpochMilliseconds()).toBe(utcEquivalent.toEpochMilliseconds());
        });

        test("'-12:00' produces an Instant 12h later in UTC than the local fields", () =>
        {
            const instant = Instant.fromIso("2024-05-09T10:00:00-12:00");
            const utcEquivalent = Instant.fromIso("2024-05-09T22:00:00Z");

            expect(instant.toEpochMilliseconds()).toBe(utcEquivalent.toEpochMilliseconds());
        });
    });
});
