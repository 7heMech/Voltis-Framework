import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { type FieldValidationOutcome, FieldValidator, type NamedRuleResolver } from "@voltis/modules/Validation/FieldValidator";
import { formatMessage } from "@voltis/modules/Validation/Helpers/messageFormatter";
import { findCustomMessage } from "@voltis/modules/Validation/Helpers/wildcardMatcher";
import { DateTimeAdapter } from "@voltis/modules/Validation/Internal/DateTimeAdapter";
import type { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import {
    AfterOrEqualRule,
    AfterRule,
    BeforeOrEqualRule,
    BeforeRule,
    BetweenDatesRule,
} from "@voltis/modules/Validation/Rules/DateRules";

type DateOrRef = Date | string | FieldReference<Date | string>;

/**
 * Chainable date field validator backed by Luxon (via the internal
 * `DateTimeAdapter`).
 *
 * Accepts `Date` instances or ISO 8601 strings as input. Output is
 * always a native JavaScript `Date` — Luxon types never escape the
 * boundary. The optional `.format(token)` chain method switches the
 * string-parsing strategy from ISO to a Luxon format token string.
 */
export class DateField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<Date, IsOptional, IsNullable>
{
    private parseFormat: string | null = null;

    public required(): DateField<false, IsNullable>
    {
        this.optionalField = false;
        return this as unknown as DateField<false, IsNullable>;
    }

    public optional(): DateField<true, IsNullable>
    {
        this.optionalField = true;
        return this as unknown as DateField<true, IsNullable>;
    }

    public nullable(): DateField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as DateField<IsOptional, true>;
    }

    public default(value: Date): DateField<false, IsNullable>
    {
        this.defaultValue = value;
        this.hasDefaultValue = true;
        this.optionalField = false;
        return this as unknown as DateField<false, IsNullable>;
    }

    /**
     * Switch string parsing from ISO 8601 (the default) to a Luxon
     * format token string (e.g. `"yyyy-MM-dd"`, `"dd/MM/yyyy HH:mm"`).
     * Existing chain methods continue to work — the parser is the only
     * thing that changes.
     */
    public format(token: string): this
    {
        this.parseFormat = token;
        return this;
    }

    public after(bound: DateOrRef): this
    {
        this.pushRule(new AfterRule(bound));
        return this;
    }

    public before(bound: DateOrRef): this
    {
        this.pushRule(new BeforeRule(bound));
        return this;
    }

    public afterOrEqual(bound: DateOrRef): this
    {
        this.pushRule(new AfterOrEqualRule(bound));
        return this;
    }

    public beforeOrEqual(bound: DateOrRef): this
    {
        this.pushRule(new BeforeOrEqualRule(bound));
        return this;
    }

    public between(low: DateOrRef, high: DateOrRef): this
    {
        this.pushRule(new BetweenDatesRule(low, high));
        return this;
    }

    /**
     * Override `executeValidation` rather than `checkType` because the
     * type check needs to coerce strings into `Date` instances using
     * the configured parse format. We run the parent's executor with
     * the coerced value once we have a confirmed Date, otherwise we
     * emit a type error.
     */
    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<Date>>
    {
        if (rawValue === null || rawValue === undefined)
        {
            return await super.executeValidation(rawValue, context, errors, resolveNamedRule);
        }

        const coerced = this.coerceInput(rawValue);

        if (coerced === null)
        {
            const overrideKey = `${context.fieldPath}.type`;
            const fromUserland = findCustomMessage(overrideKey, context.customMessages);
            const template = fromUserland ?? "The :attribute field must be a valid date.";
            errors.add(context.fieldPath, formatMessage(template, { attribute: context.attributeName }));
            return { kind: "error" };
        }

        return await super.executeValidation(coerced, context, errors, resolveNamedRule);
    }

    private coerceInput(value: unknown): Date | null
    {
        if (value instanceof Date)
        {
            return Number.isNaN(value.getTime()) ? null : value;
        }

        if (typeof value !== "string")
        {
            return null;
        }

        const result = this.parseFormat === null
            ? DateTimeAdapter.parseIso(value)
            : DateTimeAdapter.parseFormat(value, this.parseFormat);

        return result.ok ? result.date : null;
    }

    protected override checkType(value: unknown): string | null
    {
        if (!(value instanceof Date) || Number.isNaN(value.getTime()))
        {
            return "The :attribute field must be a valid date.";
        }

        return null;
    }

    protected override cloneEmpty(): DateField<IsOptional, IsNullable>
    {
        const clone = new DateField<IsOptional, IsNullable>();
        clone.parseFormat = this.parseFormat;
        return clone;
    }
}
