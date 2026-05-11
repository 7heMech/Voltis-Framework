import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import { describeComparand, resolveRefOrValue } from "@voltis/modules/Validation/Helpers/resolveRefOrValue";

/**
 * Numeric rules for `NumberField`. Every comparison rule accepts either
 * a literal `number` or a `FieldReference<number>` (from `v.ref(...)`)
 * so cross-field constraints like `max.greaterThan(v.ref('min'))` work
 * without reaching for `.refine()`.
 */

type NumberOrRef = number | FieldReference<number>;

export class MinValueRule implements ValidationRule<number>
{
    public readonly name: string = "min";
    private readonly minimum: NumberOrRef;

    public constructor(minimum: NumberOrRef)
    {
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
     * Guards against inverted bounds (`low > high`). When both bounds
     * are literal numbers we can prove the range is impossible at
     * construction time — failing loud here surfaces the mistake when
     * the schema is built (typically during dev / module import)
     * instead of producing mysterious "always invalid" failures at
     * request time.
     *
     * `FieldReference` bounds are deferred: their values aren't
     * resolved until validation runs, so an inversion check there
     * would have to live alongside the runtime resolution and could
     * legitimately depend on user input. The runtime path already
     * surfaces a comparison failure in that case.
     */
    public constructor(low: NumberOrRef, high: NumberOrRef)
    {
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

export class IntegerRule implements ValidationRule<number>
{
    public readonly name: string = "integer";

    public validate(value: number): RuleResult
    {
        if (!Number.isInteger(value))
        {
            return "Must be an integer.";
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

    public constructor(divisor: number)
    {
        this.divisor = divisor;
    }

    public placeholders(): Record<string, unknown>
    {
        return { divisor: this.divisor };
    }

    public validate(value: number): RuleResult
    {
        if (this.divisor === 0)
        {
            return "Must be a multiple of :divisor.";
        }

        const remainder = value % this.divisor;

        if (remainder !== 0)
        {
            return "Must be a multiple of :divisor.";
        }

        return true;
    }
}
