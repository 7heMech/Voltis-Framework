import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * Array-level rules for `ArrayField`. These run AFTER per-item
 * validation has produced the validated array — so `value.length` is
 * the validated length and `value[i]` are the validated items.
 *
 * Per-item validation is owned by `ArrayField.executeValidation` and
 * does not live in this file.
 */

export class MinLengthArrayRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "min";
    private readonly minimum: number;

    public constructor(minimum: number)
    {
        this.minimum = minimum;
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: this.minimum };
    }

    public validate(value: unknown[]): RuleResult
    {
        if (value.length < this.minimum)
        {
            return "Must have at least :min items.";
        }

        return true;
    }
}

export class MaxLengthArrayRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "max";
    private readonly maximum: number;

    public constructor(maximum: number)
    {
        this.maximum = maximum;
    }

    public placeholders(): Record<string, unknown>
    {
        return { max: this.maximum };
    }

    public validate(value: unknown[]): RuleResult
    {
        if (value.length > this.maximum)
        {
            return "Must have no more than :max items.";
        }

        return true;
    }
}

export class BetweenLengthArrayRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "between";
    private readonly low: number;
    private readonly high: number;

    /**
     * Guards against inverted bounds at construction time. Both
     * arguments are plain numbers (no `FieldReference` support on
     * array-length rules), so the check is unconditional — an inverted
     * range can never validate any array, and silently accepting it
     * would produce confusing "always invalid" failures far from the
     * actual mistake in the schema definition.
     */
    public constructor(low: number, high: number)
    {
        if (low > high)
        {
            throw new Error(
                `BetweenLengthArrayRule received an inverted range: low (${low}) must not exceed high (${high}).`
            );
        }

        this.low = low;
        this.high = high;
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: this.low, max: this.high };
    }

    public validate(value: unknown[]): RuleResult
    {
        if (value.length < this.low || value.length > this.high)
        {
            return "Must have between :min and :max items.";
        }

        return true;
    }
}

export class SizeArrayRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "size";
    private readonly exact: number;

    public constructor(exact: number)
    {
        this.exact = exact;
    }

    public placeholders(): Record<string, unknown>
    {
        return { size: this.exact };
    }

    public validate(value: unknown[]): RuleResult
    {
        if (value.length !== this.exact)
        {
            return "Must contain exactly :size items.";
        }

        return true;
    }
}

export class UniqueItemsRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "unique";
    private readonly selector: ((item: unknown) => unknown) | null;

    public constructor(selector: ((item: unknown) => unknown) | null = null)
    {
        this.selector = selector;
    }

    public validate(value: unknown[]): RuleResult
    {
        const seen = new Set<unknown>();

        for (const item of value)
        {
            const key = this.selector === null ? item : this.selector(item);

            if (seen.has(key))
            {
                return "Items must be unique.";
            }

            seen.add(key);
        }

        return true;
    }
}
