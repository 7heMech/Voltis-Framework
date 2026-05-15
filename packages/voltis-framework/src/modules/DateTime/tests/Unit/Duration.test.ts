import { describe, expect, test } from "bun:test";

import { Duration } from "voltis/datetime";
import { InvalidDurationError } from "@voltis/modules/DateTime/Errors/InvalidDurationError";

describe("Duration.tryParse — ISO 8601 §4.4.3 structural rules", () =>
{
    // Regression: a previous version of `IsoPatterns.duration` accepted
    // bare `'PT'` (and `'P1YT'`, `'P1DT'`, etc.) — every group inside
    // the time block was optional, so a `T` with no following time
    // component silently matched as a zero-valued duration. ISO 8601
    // §4.4.3 explicitly forbids this: the `T` designator must be
    // followed by at least one of H / M / S. The fix is a `(?=\d)`
    // lookahead after `T` in the regex; these tests pin the contract.

    test("rejects bare 'PT' (no time component after T)", () =>
    {
        const result = Duration.tryParse("PT");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidDurationError);
        }
    });

    test("rejects 'P1YT' (date component then dangling T)", () =>
    {
        // The year matches, but the T must consume at least one time
        // component or the whole duration is malformed.
        const result = Duration.tryParse("P1YT");

        expect(result.isError()).toBe(true);
    });

    test("rejects 'P1DT' (day then dangling T)", () =>
    {
        const result = Duration.tryParse("P1DT");

        expect(result.isError()).toBe(true);
    });

    test("rejects bare 'P' (no designators at all)", () =>
    {
        // Already caught by the `(?!$)` lookahead after P — pin the
        // behaviour here so it doesn't regress alongside the T fix.
        const result = Duration.tryParse("P");

        expect(result.isError()).toBe(true);
    });

    test("accepts 'PT0S' — T followed by an explicit zero seconds", () =>
    {
        // The canonical zero-duration emitted by `Duration.toIso()`.
        const result = Duration.tryParse("PT0S");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.isZero()).toBe(true);
        }
    });

    test("accepts 'PT1H' — T followed by a single hour component", () =>
    {
        const result = Duration.tryParse("PT1H");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.hours).toBe(1);
        }
    });

    test("accepts 'P1D' — date component only, no time block", () =>
    {
        const result = Duration.tryParse("P1D");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.days).toBe(1);
        }
    });

    test("accepts 'P1DT2H' — date and time components combined", () =>
    {
        const result = Duration.tryParse("P1DT2H");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.days).toBe(1);
            expect(result.value.hours).toBe(2);
        }
    });

    test("accepts '-PT15M' — negative duration with single time component", () =>
    {
        const result = Duration.tryParse("-PT15M");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.minutes).toBe(-15);
        }
    });

    test("accepts 'PT0.5H' — fractional time component", () =>
    {
        const result = Duration.tryParse("PT0.5H");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.hours).toBe(0.5);
        }
    });

    test("does not let exceptions escape — `.isOk()` is safe on malformed input", () =>
    {
        // Pin the Result contract: even a wildly malformed input must
        // surface as Result.error, never as an uncaught throw.
        expect(() =>
        {
            const result = Duration.tryParse("PT");
            result.isOk();
        }).not.toThrow();
    });
});

describe("Duration.parse — throwing variant", () =>
{
    test("throws InvalidDurationError on bare 'PT'", () =>
    {
        expect(() => Duration.parse("PT")).toThrow(InvalidDurationError);
    });

    test("still parses a valid ISO duration successfully", () =>
    {
        const duration = Duration.parse("P1DT2H30M");

        expect(duration.days).toBe(1);
        expect(duration.hours).toBe(2);
        expect(duration.minutes).toBe(30);
    });
});

describe("Duration.toIso round-trip — emits forms the parser will accept back", () =>
{
    // Sanity check: the canonical emission shape must be parseable by
    // the same regex that now enforces the §4.4.3 rules. A future
    // refactor of `toIso()` that started emitting `'PT'` for zero
    // would break this round-trip and the test catches it.

    test("Duration.ZERO round-trips through toIso → tryParse", () =>
    {
        const iso = Duration.ZERO.toIso();
        const parsed = Duration.tryParse(iso);

        expect(parsed.isOk()).toBe(true);
        if (parsed.isOk())
        {
            expect(parsed.value.isZero()).toBe(true);
        }
    });

    test("a mixed-component duration round-trips through toIso → tryParse", () =>
    {
        const original = Duration.of({ days: 1, hours: 2, minutes: 30 });
        const iso = original.toIso();
        const parsed = Duration.tryParse(iso);

        expect(parsed.isOk()).toBe(true);
        if (parsed.isOk())
        {
            expect(parsed.value.equals(original)).toBe(true);
        }
    });
});
