import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { LocalDate } from "voltis/datetime";
import { DateTimeFieldParser } from "@voltis/modules/Validation/Internal/DateTimeFieldParser";
import { type FieldValidationOutcome, FieldValidator, type NamedRuleResolver } from "@voltis/modules/Validation/FieldValidator";
import {
    DateTimeAfterOrEqualRule,
    DateTimeAfterRule,
    DateTimeBeforeOrEqualRule,
    DateTimeBeforeRule,
    DateTimeBetweenRule,
} from "@voltis/modules/Validation/Rules/DateTimeComparisonRules";
import type { DateTimeBetweenOptions } from "@voltis/modules/Validation/Types/DateTimeBetweenOptions";
import type { DateTimeComparand } from "@voltis/modules/Validation/Types/DateTimeComparand";

export type LocalDateFieldOptions = {
    /**
     * Voltis format token string used in place of the canonical
     * `yyyy-MM-dd` form. The supported tokens are documented in
     * `docs/datetime/formatting.md`.
     *
     * Example: `{ format: "dd/MM/yyyy" }` accepts inputs like
     * `"09/05/2024"`.
     */
    readonly format?: string;
};

/**
 * Chainable validator for `LocalDate` — a calendar date with no time
 * and no zone. Accepts `yyyy-MM-dd` by default; supply
 * `{ format }` for non-ISO inputs such as `"dd/MM/yyyy"`.
 */
export class LocalDateField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<LocalDate, IsOptional, IsNullable>
{
    private readonly parseFormat: string | null;

    /**
     * String-bound parser shared by every comparison rule (`after`,
     * `before`, `afterOrEqual`, `beforeOrEqual`, `between`). Bound to
     * the instance so it can honour the field's configured `format` —
     * without this, `v.localDate({ format: 'dd/MM/yyyy' })
     * .after('09/05/2024')` would silently try to ISO-parse the bound
     * and surface a confusing "Cannot compare to :reference" error
     * instead of treating the string as a value in the configured
     * format. Mirrors the string-parse branch of {@link coerceInput}
     * exactly so input and bound parsing share one source of truth.
     */
    private readonly parseStringBound = (input: string): LocalDate | null =>
    {
        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToLocalDate(input, this.parseFormat);
        }

        const parsed = LocalDate.tryParse(input);
        return parsed.isOk() ? parsed.value : null;
    };

    public constructor(options: LocalDateFieldOptions = {})
    {
        super();
        if (options.format !== undefined)
        {
            DateTimeFieldParser.validateFormat(options.format);
        }
        this.parseFormat = options.format ?? null;
    }

    public required(): LocalDateField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as LocalDateField<false, IsNullable>;
    }

    public optional(): LocalDateField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as LocalDateField<true, IsNullable>;
    }

    public nullable(): LocalDateField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as LocalDateField<IsOptional, true>;
    }

    public nullish(): LocalDateField<true, true>
    {
        this.markNullish();
        return this as unknown as LocalDateField<true, true>;
    }

    public default(value: LocalDate): LocalDateField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as LocalDateField<false, IsNullable>;
    }

    public after(bound: DateTimeComparand<LocalDate>): this
    {
        this.pushRule(new DateTimeAfterRule<LocalDate>(bound, this.parseStringBound, LocalDateField.compareLocalDates));
        return this;
    }

    public before(bound: DateTimeComparand<LocalDate>): this
    {
        this.pushRule(new DateTimeBeforeRule<LocalDate>(bound, this.parseStringBound, LocalDateField.compareLocalDates));
        return this;
    }

    public afterOrEqual(bound: DateTimeComparand<LocalDate>): this
    {
        this.pushRule(new DateTimeAfterOrEqualRule<LocalDate>(bound, this.parseStringBound, LocalDateField.compareLocalDates));
        return this;
    }

    public beforeOrEqual(bound: DateTimeComparand<LocalDate>): this
    {
        this.pushRule(new DateTimeBeforeOrEqualRule<LocalDate>(bound, this.parseStringBound, LocalDateField.compareLocalDates));
        return this;
    }

    public between(low: DateTimeComparand<LocalDate>, high: DateTimeComparand<LocalDate>, options?: DateTimeBetweenOptions): this
    {
        this.pushRule(new DateTimeBetweenRule<LocalDate>(low, high, this.parseStringBound, LocalDateField.compareLocalDates, options));
        return this;
    }

    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<LocalDate>>
    {
        if (rawValue === null || rawValue === undefined)
        {
            return await super.executeValidation(rawValue, context, errors, resolveNamedRule);
        }

        const coerced = this.coerceInput(rawValue);

        if (coerced === null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", "The :attribute field must be a valid calendar date."));
            return { kind: "error" };
        }

        return await super.executeValidation(coerced, context, errors, resolveNamedRule);
    }

    private coerceInput(value: unknown): LocalDate | null
    {
        if (value instanceof LocalDate)
        {
            return value;
        }

        if (typeof value !== "string")
        {
            return null;
        }

        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToLocalDate(value, this.parseFormat);
        }

        const parsed = LocalDate.tryParse(value);
        return parsed.isOk() ? parsed.value : null;
    }

    protected override checkType(value: unknown): string | null
    {
        if (!(value instanceof LocalDate))
        {
            return "The :attribute field must be a valid calendar date.";
        }

        return null;
    }

    protected override cloneEmpty(): LocalDateField<IsOptional, IsNullable>
    {
        if (this.parseFormat !== null)
        {
            return new LocalDateField<IsOptional, IsNullable>({ format: this.parseFormat });
        }

        return new LocalDateField<IsOptional, IsNullable>();
    }

    private static compareLocalDates(left: LocalDate, right: LocalDate): -1 | 0 | 1
    {
        return left.compareTo(right);
    }
}
