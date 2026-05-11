import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import { describeComparand, resolveRefOrValue } from "@voltis/modules/Validation/Helpers/resolveRefOrValue";
import { DateTimeAdapter } from "@voltis/modules/Validation/Internal/DateTimeAdapter";

/**
 * Date comparison rules for `DateField`. Each rule accepts
 * `Date | string | FieldReference<Date | string>` for its bound — the
 * string form is parsed via `DateTimeAdapter` (Luxon under the hood) the
 * same way the field's own input is parsed.
 *
 * Refs are resolved against the root data first, then re-parsed if the
 * resolved value is a string.
 */

type DateOrRef = Date | string | FieldReference<Date | string>;

function coerceBound(input: Date | string): Date | null
{
    const result = DateTimeAdapter.fromValue(input);

    if (!result.ok)
    {
        return null;
    }

    return result.date;
}

function resolveDate(input: DateOrRef, context: ValidationContext): Date | null
{
    const resolved = resolveRefOrValue<Date | string>(input, context);

    if (resolved === undefined || resolved === null)
    {
        return null;
    }

    return coerceBound(resolved);
}

export class AfterRule implements ValidationRule<Date>
{
    public readonly name: string = "after";
    private readonly bound: DateOrRef;

    public constructor(bound: DateOrRef)
    {
        this.bound = bound;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.bound) };
    }

    public validate(value: Date, context: ValidationContext): RuleResult
    {
        const bound = resolveDate(this.bound, context);

        if (bound === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (DateTimeAdapter.compare(value, bound) <= 0)
        {
            return "Must be after :reference.";
        }

        return true;
    }
}

export class BeforeRule implements ValidationRule<Date>
{
    public readonly name: string = "before";
    private readonly bound: DateOrRef;

    public constructor(bound: DateOrRef)
    {
        this.bound = bound;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.bound) };
    }

    public validate(value: Date, context: ValidationContext): RuleResult
    {
        const bound = resolveDate(this.bound, context);

        if (bound === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (DateTimeAdapter.compare(value, bound) >= 0)
        {
            return "Must be before :reference.";
        }

        return true;
    }
}

export class AfterOrEqualRule implements ValidationRule<Date>
{
    public readonly name: string = "afterOrEqual";
    private readonly bound: DateOrRef;

    public constructor(bound: DateOrRef)
    {
        this.bound = bound;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.bound) };
    }

    public validate(value: Date, context: ValidationContext): RuleResult
    {
        const bound = resolveDate(this.bound, context);

        if (bound === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (DateTimeAdapter.compare(value, bound) < 0)
        {
            return "Must be on or after :reference.";
        }

        return true;
    }
}

export class BeforeOrEqualRule implements ValidationRule<Date>
{
    public readonly name: string = "beforeOrEqual";
    private readonly bound: DateOrRef;

    public constructor(bound: DateOrRef)
    {
        this.bound = bound;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.bound) };
    }

    public validate(value: Date, context: ValidationContext): RuleResult
    {
        const bound = resolveDate(this.bound, context);

        if (bound === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (DateTimeAdapter.compare(value, bound) > 0)
        {
            return "Must be on or before :reference.";
        }

        return true;
    }
}

export class BetweenDatesRule implements ValidationRule<Date>
{
    public readonly name: string = "between";
    private readonly low: DateOrRef;
    private readonly high: DateOrRef;

    /**
     * Guards against inverted bounds when both arguments are literal
     * `Date` instances. Strings (parsed at runtime by
     * `DateTimeAdapter`) and `FieldReference` values are intentionally
     * skipped — their effective dates aren't known until validation
     * runs, and a deferred inversion can legitimately depend on user
     * input (a `v.ref('startsAt')` bound, say, only acquires a value
     * mid-validation). The runtime path already surfaces a comparison
     * failure in that case.
     */
    public constructor(low: DateOrRef, high: DateOrRef)
    {
        if (low instanceof Date && high instanceof Date && low.getTime() > high.getTime())
        {
            throw new Error(
                `BetweenDatesRule received an inverted range: low (${low.toISOString()}) must not exceed high (${high.toISOString()}).`
            );
        }

        this.low = low;
        this.high = high;
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: describeComparand(this.low), max: describeComparand(this.high) };
    }

    public validate(value: Date, context: ValidationContext): RuleResult
    {
        const low = resolveDate(this.low, context);
        const high = resolveDate(this.high, context);

        if (low === null || high === null)
        {
            return "Cannot compare to :min and :max because one or both are not provided.";
        }

        if (DateTimeAdapter.compare(value, low) < 0 || DateTimeAdapter.compare(value, high) > 0)
        {
            return "Must be between :min and :max.";
        }

        return true;
    }
}
