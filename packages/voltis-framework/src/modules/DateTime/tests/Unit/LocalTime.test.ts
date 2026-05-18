import { describe, expect, test } from "bun:test";

import { LocalTime } from "voltis/datetime";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";

describe("LocalTime.tryParse — field range validation", () =>
{
    // Regression: `IsoParser.parseLocalTime` validates only the regex
    // shape (`HH:MM:SS[.SSS]`), not field values. A previous version of
    // `tryParse` called the private constructor directly, which bypassed
    // `LocalTime.of(...)` and its `assertInRange` checks. The result was
    // that strings like "25:61:99" parsed cleanly into a Result.ok with
    // `.hour === 25` — a semantically corrupt LocalTime that would
    // silently corrupt every downstream calculation (comparisons,
    // arithmetic, formatting). This block pins the field-range contract
    // so that regression can never reappear.

    test("rejects '25:61:99' (every field out of range) instead of returning a corrupt instance", () =>
    {
        const result = LocalTime.tryParse("25:61:99");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidIsoStringError);
        }
    });

    test("rejects hour 24 — the smallest invalid hour past the 0–23 boundary", () =>
    {
        const result = LocalTime.tryParse("24:00:00");

        expect(result.isError()).toBe(true);
    });

    test("rejects minute 60 — boundary just past the 0–59 minute range", () =>
    {
        const result = LocalTime.tryParse("00:60:00");

        expect(result.isError()).toBe(true);
    });

    test("rejects second 60 — boundary just past the 0–59 second range", () =>
    {
        // Note: ISO 8601 leap seconds (`23:59:60`) are not supported by
        // the framework; this matches the documented surface.
        const result = LocalTime.tryParse("00:00:60");

        expect(result.isError()).toBe(true);
    });

    test("accepts the valid upper boundary 23:59:59.999", () =>
    {
        const result = LocalTime.tryParse("23:59:59.999");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.hour).toBe(23);
            expect(result.value.minute).toBe(59);
            expect(result.value.second).toBe(59);
            expect(result.value.millisecond).toBe(999);
        }
    });

    test("accepts the valid lower boundary 00:00:00", () =>
    {
        const result = LocalTime.tryParse("00:00:00");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.equals(LocalTime.MIDNIGHT)).toBe(true);
        }
    });

    test("the error message identifies which field is out of range", () =>
    {
        const result = LocalTime.tryParse("25:00:00");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            // The reason clause carries the underlying RangeError message,
            // which names the offending field ("hour"). Without this,
            // diagnosing a bad ISO input from logs is much harder.
            expect(result.error.message).toContain("hour");
            expect(result.error.message).toContain("25");
        }
    });
});

describe("LocalTime.parse — throwing variant", () =>
{
    test("throws InvalidIsoStringError on a regex-valid but field-invalid input", () =>
    {
        // `parse` delegates to `tryParse`, so it inherits the same
        // range validation. Pin the throw contract explicitly to guard
        // against the delegation being refactored away.
        expect(() => LocalTime.parse("25:61:99")).toThrow(InvalidIsoStringError);
    });

    test("still parses a valid ISO time successfully", () =>
    {
        const time = LocalTime.parse("13:45:30.500");

        expect(time.hour).toBe(13);
        expect(time.minute).toBe(45);
        expect(time.second).toBe(30);
        expect(time.millisecond).toBe(500);
    });
});
