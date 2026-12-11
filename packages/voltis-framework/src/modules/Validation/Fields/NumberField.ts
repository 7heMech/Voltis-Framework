import { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import { ColumnValueRule, ExistsRule, UniqueRule } from "#voltis/modules/Validation/Rules/DatabaseRules";
import { DatabaseRowProbe } from "#voltis/modules/Validation/Internal/DatabaseRowProbe";
import type { AcceptsFieldOutput } from "#voltis/modules/Validation/Types/AcceptsFieldOutput";
import type { DatabaseCheckTarget } from "#voltis/modules/Validation/Types/DatabaseCheckTarget";
import type { ExistsRuleOptions } from "#voltis/modules/Validation/Types/ExistsRuleOptions";
import type { FieldReference } from "#voltis/modules/Validation/Refs/FieldReference";
import type { NumberCheckColumn } from "#voltis/modules/Validation/Types/NumberCheckColumn";
import type { UniqueRuleOptions } from "#voltis/modules/Validation/Types/UniqueRuleOptions";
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
} from "#voltis/modules/Validation/Rules/NumberRules";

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

    /**
     * The value must be a safe integer, from -9007199254740991 to
     * 9007199254740991. Past that range a number has already lost
     * integer precision — 9007199254740993 arrives as 9007199254740992 —
     * so an integer there is refused with a message naming the range,
     * which `:min` and `:max` carry into a custom message.
     */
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

    /**
     * The value must not already be in `column` — an integer column of a
     * declared table (`idPrimaryKey()` and `foreignId()` included). One
     * query on the write side of the table's connection; `ignore`
     * excludes the row being updated by its primary key, and `where`
     * scopes the check to the table's own rows. A pre-check only: the
     * table's unique constraint is what stops a duplicate insert. Put
     * `.bail()` first and this rule last, so an invalid value never
     * costs a query; a column or option the rule cannot check throws
     * `QueryBuildError` here, when the chain is built.
     */
    public unique<Column extends NumberCheckColumn>(
        column: Column & AcceptsFieldOutput<Column, number>,
        options: UniqueRuleOptions<Column["$table"]> = {}
    ): this
    {
        const target = DatabaseRowProbe.resolveTarget("unique", "number", column, options.ignore, options.where);

        this.pushValueCheck(target);
        this.pushRule(new UniqueRule(target));
        return this;
    }

    /**
     * The value must be in `column` — an integer column of a declared
     * table, such as the key a foreign key references. One query on the
     * write side of the table's connection; `where` scopes the check to
     * the table's own rows. Put `.bail()` first and this rule last, so an
     * invalid value never costs a query; a column or option the rule
     * cannot check throws `QueryBuildError` here, when the chain is built.
     */
    public exists<Column extends NumberCheckColumn>(
        column: Column & AcceptsFieldOutput<Column, number>,
        options: ExistsRuleOptions<Column["$table"]> = {}
    ): this
    {
        const target = DatabaseRowProbe.resolveTarget("exists", "number", column, undefined, options.where);

        this.pushValueCheck(target);
        this.pushRule(new ExistsRule(target));
        return this;
    }

    /**
     * Pushes the field's one value check, or replaces the one an
     * earlier database rule pushed with a check that also covers
     * `target`'s column — see `ColumnValueRule`.
     */
    private pushValueCheck(target: DatabaseCheckTarget): void
    {
        for (const [entryIndex, entry] of this.validationRules.entries())
        {
            if (entry.rule instanceof ColumnValueRule)
            {
                this.validationRules[entryIndex] = { ...entry, rule: entry.rule.covering(target) };
                return;
            }
        }

        this.pushRule(new ColumnValueRule([target]));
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
