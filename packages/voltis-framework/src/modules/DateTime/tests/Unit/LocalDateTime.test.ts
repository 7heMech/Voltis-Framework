import { describe, expect, test } from "bun:test";

import { LocalDateTime } from "voltis/datetime";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";

describe("LocalDateTime.tryParse — field range validation", () =>
{
    // Regression: `IsoParser.parseLocalDateTime` validates only the
    // regex shape, not field values. A previous version of `tryParse`
    // called `LocalDate.of` / `LocalTime.of` inline without catching
    // their `RangeError`, so a regex-valid-but-field-invalid input
    // like '2024-01-01T25:00:00' caused an uncaught RangeError to
    // escape a method declared to return `Result`. Callers branching
    // on `.isOk()` would get an unexpected crash instead of an
    // `Result.error`. This block pins the Result contract so the
    // regression can never reappear.

    test("rejects '2024-01-01T25:00:00' (invalid hour) instead of crashing through Result", () =>
    {
        const result = LocalDateTime.tryParse("2024-01-01T25:00:00");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidIsoStringError);
        }
    });

    test("rejects invalid date component (month 13)", () =>
    {
        const result = LocalDateTime.tryParse("2024-13-01T00:00:00");

        expect(result.isError()).toBe(true);
    });

    test("rejects calendar-invalid date (Feb 30)", () =>
    {
        // The day matches the regex shape, but Feb 30 doesn't exist —
        // `LocalDate.of` rejects it via its leap-aware day check.
        const result = LocalDateTime.tryParse("2024-02-30T12:00:00");

        expect(result.isError()).toBe(true);
    });

    test("rejects invalid minute (60)", () =>
    {
        const result = LocalDateTime.tryParse("2024-01-01T00:60:00");

        expect(result.isError()).toBe(true);
    });

    test("rejects invalid second (60)", () =>
    {
        const result = LocalDateTime.tryParse("2024-01-01T00:00:60");

        expect(result.isError()).toBe(true);
    });

    test("does not let RangeError escape — every Result-shaped caller is safe", () =>
    {
        // Belt-and-braces: the previous bug crashed at the `.isOk()`
        // branch boundary because the RangeError escaped synchronously
        // *before* the return statement. Probe that boundary directly:
        // simply *reading* `.isOk()` should not throw.
        expect(() =>
        {
            const result = LocalDateTime.tryParse("9999-99-99T99:99:99");
            // eslint-disable-next-line @typescript-eslint/no-unused-expressions
            result.isOk();
        }).not.toThrow();
    });

    test("accepts a valid ISO datetime at the day boundary 23:59:59.999", () =>
    {
        const result = LocalDateTime.tryParse("2024-05-09T23:59:59.999");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.year).toBe(2024);
            expect(result.value.month).toBe(5);
            expect(result.value.day).toBe(9);
            expect(result.value.hour).toBe(23);
            expect(result.value.minute).toBe(59);
            expect(result.value.second).toBe(59);
            expect(result.value.millisecond).toBe(999);
        }
    });

    test("the error message identifies which field is out of range", () =>
    {
        const result = LocalDateTime.tryParse("2024-01-01T25:00:00");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error.message).toContain("hour");
            expect(result.error.message).toContain("25");
        }
    });
});

describe("LocalDateTime.parse — throwing variant", () =>
{
    test("throws InvalidIsoStringError on a regex-valid but field-invalid input", () =>
    {
        // `parse` delegates to `tryParse`, so it inherits the fix.
        // Pin the throw contract explicitly.
        expect(() => LocalDateTime.parse("2024-01-01T25:00:00")).toThrow(InvalidIsoStringError);
    });

    test("still parses a valid ISO datetime successfully", () =>
    {
        const datetime = LocalDateTime.parse("2024-05-09T13:45:30.500");

        expect(datetime.year).toBe(2024);
        expect(datetime.month).toBe(5);
        expect(datetime.day).toBe(9);
        expect(datetime.hour).toBe(13);
        expect(datetime.minute).toBe(45);
        expect(datetime.second).toBe(30);
        expect(datetime.millisecond).toBe(500);
    });
});
