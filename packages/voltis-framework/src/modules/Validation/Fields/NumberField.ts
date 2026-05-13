import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import type { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import {
    BetweenValueRule,
    FiniteRule,
    GreaterThanOrEqualRule,
    GreaterThanRule,
    IntegerRule,
    LessThanOrEqualRule,
    LessThanRule,
    MaxValueRule,
    MinValueRule,
    MultipleOfRule,
    NegativeRule,
    PositiveRule,
} from "@voltis/modules/Validation/Rules/NumberRules";

type NumberOrRef = number | FieldReference<number>;

/**
 * Chainable number field validator.
 *
 * Type-checks for finite-or-infinite `number` (NaN is rejected at the
 * type-check stage; `Infinity` is allowed unless `.finite()` is added).
 * No string-to-number coercion — the value must already be a number.
 */
export class NumberField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<number, IsOptional, IsNullable>
{
    public required(): NumberField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as NumberField<false, IsNullable>;
    }

    public optional(): NumberField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as NumberField<true, IsNullable>;
    }

    public nullable(): NumberField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as NumberField<IsOptional, true>;
    }

    public nullish(): NumberField<true, true>
    {
        this.markNullish();
        return this as unknown as NumberField<true, true>;
    }

    public default(value: number): NumberField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as NumberField<false, IsNullable>;
    }

    public min(minimum: NumberOrRef): this
    {
        this.pushRule(new MinValueRule(minimum));
        return this;
    }

    public max(maximum: NumberOrRef): this
    {
        this.pushRule(new MaxValueRule(maximum));
        return this;
    }

    public between(low: NumberOrRef, high: NumberOrRef): this
    {
        this.pushRule(new BetweenValueRule(low, high));
        return this;
    }

    public greaterThan(threshold: NumberOrRef): this
    {
        this.pushRule(new GreaterThanRule(threshold));
        return this;
    }

    public lessThan(threshold: NumberOrRef): this
    {
        this.pushRule(new LessThanRule(threshold));
        return this;
    }

    public greaterThanOrEqual(threshold: NumberOrRef): this
    {
        this.pushRule(new GreaterThanOrEqualRule(threshold));
        return this;
    }

    public lessThanOrEqual(threshold: NumberOrRef): this
    {
        this.pushRule(new LessThanOrEqualRule(threshold));
        return this;
    }

    public integer(): this
    {
        this.pushRule(new IntegerRule());
        return this;
    }

    public finite(): this
    {
        this.pushRule(new FiniteRule());
        return this;
    }

    public positive(): this
    {
        this.pushRule(new PositiveRule());
        return this;
    }

    public negative(): this
    {
        this.pushRule(new NegativeRule());
        return this;
    }

    public multipleOf(divisor: number): this
    {
        this.pushRule(new MultipleOfRule(divisor));
        return this;
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "number" || Number.isNaN(value))
        {
            return "The :attribute field must be a number.";
        }

        return null;
    }

    protected override cloneEmpty(): NumberField<IsOptional, IsNullable>
    {
        return new NumberField<IsOptional, IsNullable>();
    }
}
