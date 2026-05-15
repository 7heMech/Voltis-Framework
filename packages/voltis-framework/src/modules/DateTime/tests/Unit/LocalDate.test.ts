import { describe, expect, test } from "bun:test";

import { LocalDate } from "voltis/datetime";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";

describe("LocalDate.tryParse — field range validation (defence-in-depth)", () =>
{
    // Regression: `LocalDate.tryParse` previously called the private
    // constructor directly, bypassing `LocalDate.of`'s `assertInRange`.
    // `IsoParser.parseLocalDate` does calendar-validate today, so the
    // bug wasn't observable from the outside — but the path was a
    // latent regression risk: if the parser ever dropped a check, the
    // constructor would silently accept out-of-range values. This
    // block pins the contract: out-of-range fields must always surface
    // as `Result.error`, never reach the constructed instance.

    test("rejects month 13 — returns Result.error, never a corrupt instance", () =>
    {
        const result = LocalDate.tryParse("2024-13-01");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidIsoStringError);
        }
    });

    test("rejects calendar-invalid date (Feb 30)", () =>
    {
        const result = LocalDate.tryParse("2024-02-30");

        expect(result.isError()).toBe(true);
    });

    test("rejects calendar-invalid date in a non-leap year (Feb 29, 2023)", () =>
    {
        const result = LocalDate.tryParse("2023-02-29");

        expect(result.isError()).toBe(true);
    });

    test("accepts the valid leap-year boundary (Feb 29, 2024)", () =>
    {
        const result = LocalDate.tryParse("2024-02-29");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.year).toBe(2024);
            expect(result.value.month).toBe(2);
            expect(result.value.day).toBe(29);
        }
    });

    test("accepts the valid lower boundary 0001-01-01", () =>
    {
        const result = LocalDate.tryParse("0001-01-01");

        expect(result.isOk()).toBe(true);
    });

    test("does not let RangeError escape — `.isOk()` is always safe to call", () =>
    {
        expect(() =>
        {
            const result = LocalDate.tryParse("9999-99-99");
            result.isOk();
        }).not.toThrow();
    });
});

describe("LocalDate.parse — throwing variant", () =>
{
    test("throws InvalidIsoStringError on out-of-range fields", () =>
    {
        expect(() => LocalDate.parse("2024-13-01")).toThrow(InvalidIsoStringError);
    });

    test("still parses a valid ISO date successfully", () =>
    {
        const date = LocalDate.parse("2024-05-09");

        expect(date.year).toBe(2024);
        expect(date.month).toBe(5);
        expect(date.day).toBe(9);
    });
});
