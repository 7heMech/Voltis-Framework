import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { LocalDateTime } from "voltis/datetime";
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

export type LocalDateTimeFieldOptions = {
    readonly format?: string;
    readonly precision?: "seconds" | "milliseconds";
};

const ISO_HAS_FRACTIONAL_SECOND = /\.\d+$/u;

/**
 * Chainable validator for `LocalDateTime` — a wall-clock date+time
 * with no zone. Accepts `yyyy-MM-ddTHH:mm:ss[.SSS]` by default;
 * supply `{ format }` for non-ISO inputs.
 */
export class LocalDateTimeField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<LocalDateTime, IsOptional, IsNullable>
{
    private readonly parseFormat: string | null;
    private readonly precision: "seconds" | "milliseconds";

    /**
     * String-bound parser shared by every comparison rule (`after`,
     * `before`, `afterOrEqual`, `beforeOrEqual`, `between`). Bound to
     * the instance so it can honour the field's configured `format`
     * and `precision`. Mirrors the string-parse branch of
     * {@link coerceInput} exactly so input and bound parsing share
     * one source of truth.
     */
    private readonly parseStringBound = (input: string): LocalDateTime | null =>
    {
        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToLocalDateTime(input, this.parseFormat, this.precision);
        }

        if (this.precision === "seconds" && ISO_HAS_FRACTIONAL_SECOND.test(input))
        {
            return null;
        }

        const parsed = LocalDateTime.tryParse(input);
        return parsed.isOk() ? parsed.value : null;
    };

    public constructor(options: LocalDateTimeFieldOptions = {})
    {
        super();
        if (options.format !== undefined)
        {
            DateTimeFieldParser.validateFormat(options.format);
        }
        this.parseFormat = options.format ?? null;
        this.precision = options.precision ?? "milliseconds";
    }

    public required(): LocalDateTimeField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as LocalDateTimeField<false, IsNullable>;
    }

    public optional(): LocalDateTimeField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as LocalDateTimeField<true, IsNullable>;
    }

    public nullable(): LocalDateTimeField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as LocalDateTimeField<IsOptional, true>;
    }

    public nullish(): LocalDateTimeField<true, true>
    {
        this.markNullish();
        return this as unknown as LocalDateTimeField<true, true>;
    }

    public default(value: LocalDateTime): LocalDateTimeField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as LocalDateTimeField<false, IsNullable>;
    }

    public after(bound: DateTimeComparand<LocalDateTime>): this
    {
        this.pushRule(new DateTimeAfterRule<LocalDateTime>(bound, this.parseStringBound, LocalDateTimeField.compareLocalDateTimes));
        return this;
    }

    public before(bound: DateTimeComparand<LocalDateTime>): this
    {
        this.pushRule(new DateTimeBeforeRule<LocalDateTime>(bound, this.parseStringBound, LocalDateTimeField.compareLocalDateTimes));
        return this;
    }

    public afterOrEqual(bound: DateTimeComparand<LocalDateTime>): this
    {
        this.pushRule(new DateTimeAfterOrEqualRule<LocalDateTime>(bound, this.parseStringBound, LocalDateTimeField.compareLocalDateTimes));
        return this;
    }

    public beforeOrEqual(bound: DateTimeComparand<LocalDateTime>): this
    {
        this.pushRule(new DateTimeBeforeOrEqualRule<LocalDateTime>(bound, this.parseStringBound, LocalDateTimeField.compareLocalDateTimes));
        return this;
    }

    public between(low: DateTimeComparand<LocalDateTime>, high: DateTimeComparand<LocalDateTime>, options?: DateTimeBetweenOptions): this
    {
        this.pushRule(new DateTimeBetweenRule<LocalDateTime>(low, high, this.parseStringBound, LocalDateTimeField.compareLocalDateTimes, options));
        return this;
    }

    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<LocalDateTime>>
    {
        if (rawValue === null || rawValue === undefined)
        {
            return await super.executeValidation(rawValue, context, errors, resolveNamedRule);
        }

        const coerced = this.coerceInput(rawValue);

        if (coerced === null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", "The :attribute field must be a valid local datetime."));
            return { kind: "error" };
        }

        return await super.executeValidation(coerced, context, errors, resolveNamedRule);
    }

    private coerceInput(value: unknown): LocalDateTime | null
    {
        if (value instanceof LocalDateTime)
        {
            return value;
        }

        if (typeof value !== "string")
        {
            return null;
        }

        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToLocalDateTime(value, this.parseFormat, this.precision);
        }

        if (this.precision === "seconds" && ISO_HAS_FRACTIONAL_SECOND.test(value))
        {
            return null;
        }

        const parsed = LocalDateTime.tryParse(value);
        return parsed.isOk() ? parsed.value : null;
    }

    protected override checkType(value: unknown): string | null
    {
        if (!(value instanceof LocalDateTime))
        {
            return "The :attribute field must be a valid local datetime.";
        }

        return null;
    }

    protected override cloneEmpty(): LocalDateTimeField<IsOptional, IsNullable>
    {
        const options: LocalDateTimeFieldOptions = { precision: this.precision };

        if (this.parseFormat !== null)
        {
            return new LocalDateTimeField<IsOptional, IsNullable>({ ...options, format: this.parseFormat });
        }

        return new LocalDateTimeField<IsOptional, IsNullable>(options);
    }

    private static compareLocalDateTimes(left: LocalDateTime, right: LocalDateTime): -1 | 0 | 1
    {
        return left.compareTo(right);
    }
}
