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

describe("Duration.tryParse — week designator mutual exclusion (ISO 8601 §4.4.3.3)", () =>
{
    // Regression: the previous `IsoPatterns.duration` regex placed
    // the `W` designator in-line with the other date components, so
    // any combination of W with years / months / days / time was
    // silently accepted. ISO 8601 §4.4.3.3 mandates that when `W`
    // is present, no other designator may be — `P1W` is a complete
    // duration; `P1W1D`, `P1Y1W`, `P1M2W`, etc. are not.
    //
    // Subtle bonus: the old pattern had an *asymmetric* failure mode
    // — `P1Y1W` was accepted but `P1W1Y` was rejected, because Y
    // had to appear before W to satisfy the in-line ordering. That
    // asymmetry alone was a tell that the grammar was wrong.
    //
    // The fix moves `W` into its own branch of an alternation, so
    // every illegal combination is rejected regardless of ordering.

    describe("standalone P{n}W is accepted", () =>
    {
        test("'P1W' parses to weeks=1", () =>
        {
            const result = Duration.tryParse("P1W");

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value.weeks).toBe(1);
            }
        });

        test("'P0W' parses to weeks=0 (the literal-zero edge)", () =>
        {
            // A future refactor of the regex must not require a
            // non-zero week count — zero is a valid (if unusual)
            // ISO duration component.
            const result = Duration.tryParse("P0W");

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value.weeks).toBe(0);
            }
        });

        test("'P1.5W' parses to weeks=1.5 (fractional component preserved)", () =>
        {
            // ISO 8601 permits a decimal fraction on the smallest
            // designator. Since W is alone, it qualifies.
            const result = Duration.tryParse("P1.5W");

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value.weeks).toBe(1.5);
            }
        });

        test("'-P1W' parses to weeks=-1 (negative form)", () =>
        {
            const result = Duration.tryParse("-P1W");

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value.weeks).toBe(-1);
            }
        });
    });

    describe("W combined with any other designator is rejected", () =>
    {
        test("rejects 'P1W1D' (W with days — the headline case)", () =>
        {
            const result = Duration.tryParse("P1W1D");

            expect(result.isError()).toBe(true);
            if (result.isError())
            {
                expect(result.error).toBeInstanceOf(InvalidDurationError);
            }
        });

        test("rejects 'P1Y1W' (year before W — the asymmetric-acceptance case)", () =>
        {
            // The old pattern accepted this because Y appeared
            // before W in the in-line ordering and both groups were
            // optional. The W-alone alternation rejects it cleanly.
            const result = Duration.tryParse("P1Y1W");

            expect(result.isError()).toBe(true);
        });

        test("rejects 'P1W1Y' (W before year — pinning the same rule from the other direction)", () =>
        {
            // The old pattern *already* rejected this for the wrong
            // reason: Y had to come before W in its ordering. With
            // the alternation, both orderings reject for the right
            // reason: W is in an exclusive branch.
            const result = Duration.tryParse("P1W1Y");

            expect(result.isError()).toBe(true);
        });

        test("rejects 'P1M2W' (month + week mix)", () =>
        {
            const result = Duration.tryParse("P1M2W");

            expect(result.isError()).toBe(true);
        });

        test("rejects 'P2WT3H' (W with time-block components)", () =>
        {
            // The time block was independently optional in the old
            // pattern, so W + time was particularly easy to slip
            // through. The new alternation rejects W in either of
            // its date-side OR time-side companion forms.
            const result = Duration.tryParse("P2WT3H");

            expect(result.isError()).toBe(true);
        });

        test("rejects 'P3W4D' (W followed by D)", () =>
        {
            const result = Duration.tryParse("P3W4D");

            expect(result.isError()).toBe(true);
        });

        test("rejects '-P1W1D' (negative form does not bypass the rule)", () =>
        {
            // Belt-and-braces: confirm the sign prefix doesn't
            // somehow open up a parallel grammar where W is allowed
            // alongside other components.
            const result = Duration.tryParse("-P1W1D");

            expect(result.isError()).toBe(true);
        });
    });

    describe("non-W multi-component forms remain accepted", () =>
    {
        // Regression guard against the new alternation accidentally
        // narrowing the grammar. The full PnYnMnDTnHnMnS form must
        // still parse with every component correctly populated.

        test("'P1Y2M3DT4H5M6S' — every designator populated correctly", () =>
        {
            const result = Duration.tryParse("P1Y2M3DT4H5M6S");

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value.years).toBe(1);
                expect(result.value.months).toBe(2);
                expect(result.value.days).toBe(3);
                expect(result.value.hours).toBe(4);
                expect(result.value.minutes).toBe(5);
                expect(result.value.seconds).toBe(6);
                expect(result.value.weeks).toBe(0);
            }
        });

        test("'P1DT2H' — partial form still parses", () =>
        {
            const result = Duration.tryParse("P1DT2H");

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value.days).toBe(1);
                expect(result.value.hours).toBe(2);
            }
        });

        test("'PT1.5S' — fractional seconds preserved through the new named-group parser", () =>
        {
            // Named capture groups were introduced alongside the
            // alternation; this case confirms the sub-second
            // fractional split still works end-to-end.
            const result = Duration.tryParse("PT1.5S");

            expect(result.isOk()).toBe(true);
            if (result.isOk())
            {
                expect(result.value.seconds).toBe(1);
                expect(result.value.milliseconds).toBe(500);
            }
        });
    });
});
