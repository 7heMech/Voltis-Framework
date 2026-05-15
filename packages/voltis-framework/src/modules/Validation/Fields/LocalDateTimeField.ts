import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { LocalDateTime } from "voltis/datetime";
import { resolveDefaultLocale } from "@voltis/modules/DateTime/Internal/DefaultsResolver";
import { FormatTokens } from "@voltis/modules/DateTime/Internal/FormatTokens";
import { LuxonAdapter } from "@voltis/modules/DateTime/Internal/LuxonAdapter";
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

    public constructor(options: LocalDateTimeFieldOptions = {})
    {
        super();
        if (options.format !== undefined)
        {
            FormatTokens.validate(options.format);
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
        this.pushRule(new DateTimeAfterRule<LocalDateTime>(bound, LocalDateTimeField.parseStringBound, LocalDateTimeField.compareLocalDateTimes));
        return this;
    }

    public before(bound: DateTimeComparand<LocalDateTime>): this
    {
        this.pushRule(new DateTimeBeforeRule<LocalDateTime>(bound, LocalDateTimeField.parseStringBound, LocalDateTimeField.compareLocalDateTimes));
        return this;
    }

    public afterOrEqual(bound: DateTimeComparand<LocalDateTime>): this
    {
        this.pushRule(new DateTimeAfterOrEqualRule<LocalDateTime>(bound, LocalDateTimeField.parseStringBound, LocalDateTimeField.compareLocalDateTimes));
        return this;
    }

    public beforeOrEqual(bound: DateTimeComparand<LocalDateTime>): this
    {
        this.pushRule(new DateTimeBeforeOrEqualRule<LocalDateTime>(bound, LocalDateTimeField.parseStringBound, LocalDateTimeField.compareLocalDateTimes));
        return this;
    }

    public between(low: DateTimeComparand<LocalDateTime>, high: DateTimeComparand<LocalDateTime>, options?: DateTimeBetweenOptions): this
    {
        this.pushRule(new DateTimeBetweenRule<LocalDateTime>(low, high, LocalDateTimeField.parseStringBound, LocalDateTimeField.compareLocalDateTimes, options));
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
            return LocalDateTimeField.parseWithFormat(value, this.parseFormat, this.precision);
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

    private static parseStringBound(input: string): LocalDateTime | null
    {
        const parsed = LocalDateTime.tryParse(input);
        return parsed.isOk() ? parsed.value : null;
    }

    private static compareLocalDateTimes(left: LocalDateTime, right: LocalDateTime): -1 | 0 | 1
    {
        return left.compareTo(right);
    }

    private static parseWithFormat(
        input: string,
        format: string,
        precision: "seconds" | "milliseconds"
    ): LocalDateTime | null
    {
        const parsed = LuxonAdapter.tryParseWithFormat(input, format, resolveDefaultLocale());

        if (parsed.isError())
        {
            return null;
        }

        if (precision === "seconds" && parsed.value.millisecond !== 0)
        {
            return null;
        }

        try
        {
            return LocalDateTime.of(
                parsed.value.year,
                parsed.value.month,
                parsed.value.day,
                parsed.value.hour,
                parsed.value.minute,
                parsed.value.second,
                parsed.value.millisecond
            );
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return null;
            }
            throw error;
        }
    }
}
