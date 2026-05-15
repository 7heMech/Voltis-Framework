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
