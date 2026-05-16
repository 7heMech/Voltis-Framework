import { describe, expect, test } from "bun:test";

import { Instant } from "voltis/datetime";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";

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

        test("rejects '+25:00' — the original headline bug", () =>
        {
            // This is the case that exposed the gap during probing:
            // before the fix, '+25:00' was accepted, parsed to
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
