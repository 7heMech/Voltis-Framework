import type { RuleResult, ValidationRule } from "#voltis/modules/Validation/Contracts/ValidationRule";
import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";
import type { FieldReference } from "#voltis/modules/Validation/Refs/FieldReference";
import { describeComparand, resolveRefOrValue } from "#voltis/modules/Validation/Helpers/resolveRefOrValue";

/**
 * Numeric rules for `NumberField`. Every comparison rule accepts either
 * a literal `number` or a `FieldReference<number>` (from `v.ref(...)`)
 * so cross-field constraints like `max.greaterThan(v.ref('min'))` work
 * without reaching for `.refine()`.
 */

type NumberOrRef = number | FieldReference<number>;

/**
 * Rejects a non-finite literal bound (NaN, Infinity, -Infinity) at
 * schema-construction time. All three values are valid `number`
 * runtime types but they silently misconfigure comparison rules:
 *
 *  - **NaN bounds**: every IEEE 754 comparison with NaN returns
 *    `false`, so `value < NaN` and `value > NaN` are always false.
 *    A `MinValueRule(NaN)` therefore accepts every numeric input,
 *    and a `MaxValueRule(NaN)` does the same — the rule looks
 *    configured but does nothing. `BetweenValueRule(NaN, 10)` has
 *    a half-disabled lower bound (anything ≤ 10 passes, regardless
 *    of how small).
 *  - **Infinity / -Infinity bounds**: technically valid as
 *    "unbounded that side" but almost always a typo or arithmetic
 *    accident. `MinValueRule(Infinity)` only accepts Infinity
 *    itself; `MaxValueRule(-Infinity)` rejects every finite input.
 *    Schema authors that genuinely want an unbounded side should
 *    drop the rule entirely, not pass an infinite bound — so we
 *    fail loud here to flag the mistake.
 *
 * `FieldReference` bounds are intentionally skipped (their effective
 * value isn't known until validation runs). The same deferral logic
 * the inverted-range check uses, mirrored from `DateRules.ts`'
 * `assertValidDateBound` precedent.
 */
function assertFiniteLiteralBound(bound: NumberOrRef, ruleName: string, role: string): void
{
    if (typeof bound === "number" && !Number.isFinite(bound))
    {
        throw new Error(
            `${ruleName} received an invalid ${role} bound (${bound}): must be a finite number (NaN and ±Infinity are not allowed).`
        );
    }
}

export class MinValueRule implements ValidationRule<number>
{
    public readonly name: string = "min";
    private readonly minimum: NumberOrRef;

    public constructor(minimum: NumberOrRef)
    {
        assertFiniteLiteralBound(minimum, "MinValueRule", "minimum");
        this.minimum = minimum;
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: describeComparand(this.minimum) };
    }

    public validate(value: number, context: ValidationContext): RuleResult
    {
        const resolved = resolveRefOrValue<number>(this.minimum, context);

        if (resolved === undefined || resolved === null)
        {
            return "Cannot compare to :min because it is not provided.";
        }

        if (value < resolved)
        {
            return "Must be at least :min.";
        }

        return true;
    }
}

export class MaxValueRule implements ValidationRule<number>
{
    public readonly name: string = "max";
    private readonly maximum: NumberOrRef;

    public constructor(maximum: NumberOrRef)
    {
        assertFiniteLiteralBound(maximum, "MaxValueRule", "maximum");
        this.maximum = maximum;
    }

    public placeholders(): Record<string, unknown>
    {
        return { max: describeComparand(this.maximum) };
    }

    public validate(value: number, context: ValidationContext): RuleResult
    {
        const resolved = resolveRefOrValue<number>(this.maximum, context);

        if (resolved === undefined || resolved === null)
        {
            return "Cannot compare to :max because it is not provided.";
        }

        if (value > resolved)
        {
            return "Must be no more than :max.";
        }

        return true;
    }
}

export class BetweenValueRule implements ValidationRule<number>
{
    public readonly name: string = "between";
    private readonly low: NumberOrRef;
    private readonly high: NumberOrRef;

    /**
     * Guards against two classes of programmer error at schema-
     * construction time:
     *
     *  1. **Non-finite literal bounds** (`NaN`, `±Infinity`). NaN
     *     bounds disable the comparison silently — every IEEE 754
     *     comparison with NaN returns false, so a `BetweenValueRule(NaN, 10)`
     *     accepts every value ≤ 10 (the lower bound is gone but
     *     the rule looks configured). Infinity bounds technically
     *     work but almost always indicate a typo or arithmetic
     *     accident. Caught by `assertFiniteLiteralBound` before the
     *     inversion check runs (which itself returns `false` for
     *     any comparison involving NaN, so it would silently miss
     *     the misconfiguration).
     *
     *  2. **Inverted ranges** (`low > high`) when both bounds are
     *     literal numbers. Failing loud here surfaces the mistake
     *     when the schema is built (typically during dev / module
     *     import) instead of producing mysterious "always invalid"
     *     failures at request time.
     *
     * `FieldReference` bounds are deferred for both checks: their
     * values aren't resolved until validation runs, so any
     * compile-time check there could legitimately depend on user
     * input. The runtime path surfaces a clean comparison failure
     * in that case.
     */
    public constructor(low: NumberOrRef, high: NumberOrRef)
    {
        assertFiniteLiteralBound(low, "BetweenValueRule", "low");
        assertFiniteLiteralBound(high, "BetweenValueRule", "high");

        if (typeof low === "number" && typeof high === "number" && low > high)
        {
            throw new Error(
                `BetweenValueRule received an inverted range: low (${low}) must not exceed high (${high}).`
            );
        }

        this.low = low;
        this.high = high;
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: describeComparand(this.low), max: describeComparand(this.high) };
    }

    public validate(value: number, context: ValidationContext): RuleResult
    {
        const low = resolveRefOrValue<number>(this.low, context);
        const high = resolveRefOrValue<number>(this.high, context);

        if (low === undefined || low === null || high === undefined || high === null)
        {
            return "Cannot compare to :min and :max because one or both are not provided.";
        }

        if (value < low || value > high)
        {
            return "Must be between :min and :max.";
        }

        return true;
    }
}

export class GreaterThanRule implements ValidationRule<number>
{
    public readonly name: string = "greaterThan";
    private readonly threshold: NumberOrRef;

    public constructor(threshold: NumberOrRef)
    {
        assertFiniteLiteralBound(threshold, "GreaterThanRule", "threshold");
        this.threshold = threshold;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.threshold) };
    }

    public validate(value: number, context: ValidationContext): RuleResult
    {
        const resolved = resolveRefOrValue<number>(this.threshold, context);

        if (resolved === undefined || resolved === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (value <= resolved)
        {
            return "Must be greater than :reference.";
        }

        return true;
    }
}

export class LessThanRule implements ValidationRule<number>
{
    public readonly name: string = "lessThan";
    private readonly threshold: NumberOrRef;

    public constructor(threshold: NumberOrRef)
    {
        assertFiniteLiteralBound(threshold, "LessThanRule", "threshold");
        this.threshold = threshold;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.threshold) };
    }

    public validate(value: number, context: ValidationContext): RuleResult
    {
        const resolved = resolveRefOrValue<number>(this.threshold, context);

        if (resolved === undefined || resolved === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (value >= resolved)
        {
            return "Must be less than :reference.";
        }

        return true;
    }
}

export class GreaterThanOrEqualRule implements ValidationRule<number>
{
    public readonly name: string = "greaterThanOrEqual";
    private readonly threshold: NumberOrRef;

    public constructor(threshold: NumberOrRef)
    {
        assertFiniteLiteralBound(threshold, "GreaterThanOrEqualRule", "threshold");
        this.threshold = threshold;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.threshold) };
    }

    public validate(value: number, context: ValidationContext): RuleResult
    {
        const resolved = resolveRefOrValue<number>(this.threshold, context);

        if (resolved === undefined || resolved === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (value < resolved)
        {
            return "Must be greater than or equal to :reference.";
        }

        return true;
    }
}

export class LessThanOrEqualRule implements ValidationRule<number>
{
    public readonly name: string = "lessThanOrEqual";
    private readonly threshold: NumberOrRef;

    public constructor(threshold: NumberOrRef)
    {
        assertFiniteLiteralBound(threshold, "LessThanOrEqualRule", "threshold");
        this.threshold = threshold;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.threshold) };
    }

    public validate(value: number, context: ValidationContext): RuleResult
    {
        const resolved = resolveRefOrValue<number>(this.threshold, context);

        if (resolved === undefined || resolved === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (value > resolved)
        {
            return "Must be less than or equal to :reference.";
        }

        return true;
    }
}

/**
 * Two checks with two messages: a value that is no integer at all — a
 * fraction or an infinity — gets the plain message, and an integer
 * past the safe range one naming the range, since telling a client
 * that 1e21 is not an integer would be false.
 */
export class IntegerRule implements ValidationRule<number>
{
    public readonly name: string = "integer";

    public placeholders(): Record<string, unknown>
    {
        return { min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER };
    }

    public validate(value: number): RuleResult
    {
        if (!Number.isInteger(value))
        {
            return "Must be an integer.";
        }

        if (!Number.isSafeInteger(value))
        {
            return "Must be an integer between :min and :max.";
        }

        return true;
    }
}

export class FiniteRule implements ValidationRule<number>
{
    public readonly name: string = "finite";

    public validate(value: number): RuleResult
    {
        if (!Number.isFinite(value))
        {
            return "Must be a finite number.";
        }

        return true;
    }
}

export class PositiveRule implements ValidationRule<number>
{
    public readonly name: string = "positive";

    public validate(value: number): RuleResult
    {
        if (value <= 0)
        {
            return "Must be a positive number.";
        }

        return true;
    }
}

export class NegativeRule implements ValidationRule<number>
{
    public readonly name: string = "negative";

    public validate(value: number): RuleResult
    {
        if (value >= 0)
        {
            return "Must be a negative number.";
        }

        return true;
    }
}

export class MultipleOfRule implements ValidationRule<number>
{
    public readonly name: string = "multipleOf";
    private readonly divisor: number;

    /**
     * Guards programmer errors at schema-construction time. A zero,
     * negative, or non-finite divisor is never meaningful — letting
     * those slip through to `validate(...)` would surface as a
     * misleading "Must be a multiple of 0" message on every
     * incoming request, hours after the schema was actually wired
     * wrong.
     *
     * Negative divisors aren't supported even though "multiple of
     * -2" and "multiple of 2" describe the same set: the error
     * message would render an unpleasant negative literal, and
     * userland that genuinely wants a signed divisor can pass
     * `Math.abs(...)` explicitly.
     */
    public constructor(divisor: number)
    {
        if (!Number.isFinite(divisor) || divisor <= 0)
        {
            throw new Error(
                `MultipleOfRule received an invalid divisor (${divisor}): must be a positive, finite number.`
            );
        }

        this.divisor = divisor;
    }

    public placeholders(): Record<string, unknown>
    {
        return { divisor: this.divisor };
    }

    /**
     * Decimal-multiple checks under IEEE 754 can't be done with a
     * raw `%` against zero. `0.1` isn't exactly representable, so
     * `0.3 % 0.1` returns ~0.09999999999999998 — a naive `=== 0`
     * check would reject 0.3 as a multiple of 0.1 even though it
     * mathematically is. The same is true for many common decimal
     * multiples (0.6, 0.9, 0.25, 10 % 0.1, ...).
     *
     * The tolerant check below allows two valid floating-point
     * shapes for a true multiple:
     *
     *  - **`absRemainder ≈ 0`** — the rounding error pulled the
     *    remainder *down* toward zero.
     *  - **`absRemainder ≈ divisor`** — the rounding error pushed
     *    the remainder *up* past a whole divisor; e.g.
     *    `1.2 % 0.1` returns ~0.0999..., which is "almost a full
     *    divisor" rather than "almost zero".
     *
     * The tolerance scales with the larger of `|value|`, `divisor`,
     * and `1`. One ulp at the relevant magnitude is the unavoidable
     * floor on rounding error, so `Number.EPSILON * scale` is a
     * principled (not arbitrary) tolerance — it tracks the
     * precision of the operands rather than fixing an absolute
     * value that would be wrong at extremes.
     *
     * NaN and Infinity short-circuit to failure because they are
     * never multiples of any finite divisor — `NaN % d` is `NaN`
     * and would otherwise slip through the `>` comparisons (every
     * comparison with NaN is `false`).
     */
    public validate(value: number): RuleResult
    {
        if (!Number.isFinite(value))
        {
            return "Must be a multiple of :divisor.";
        }

        const absRemainder = Math.abs(value % this.divisor);
        const tolerance = Number.EPSILON * Math.max(Math.abs(value), this.divisor, 1);

        if (absRemainder > tolerance && this.divisor - absRemainder > tolerance)
        {
            return "Must be a multiple of :divisor.";
        }

        return true;
    }
}
