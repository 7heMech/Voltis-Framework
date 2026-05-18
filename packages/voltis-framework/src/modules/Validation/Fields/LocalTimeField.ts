import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { LocalTime } from "voltis/datetime";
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

export type LocalTimeFieldOptions = {
    readonly format?: string;
    /**
     * Reject inputs with finer precision than this. With `'seconds'`,
     * `"09:30:15.123"` is rejected even though it parses. Defaults to
     * `'milliseconds'` — every well-formed ISO time is accepted.
     */
    readonly precision?: "seconds" | "milliseconds";
};

const ISO_TIME_HAS_FRACTIONAL_SECOND = /\.\d+$/u;

/**
 * Chainable validator for `LocalTime` — a wall-clock time with no
 * date and no zone. Accepts `HH:mm:ss[.SSS]` by default; supply
 * `{ format }` for non-ISO inputs.
 */
export class LocalTimeField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<LocalTime, IsOptional, IsNullable>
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
    private readonly parseStringBound = (input: string): LocalTime | null =>
    {
        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToLocalTime(input, this.parseFormat, this.precision);
        }

        if (this.precision === "seconds" && ISO_TIME_HAS_FRACTIONAL_SECOND.test(input))
        {
            return null;
        }

        const parsed = LocalTime.tryParse(input);
        return parsed.isOk() ? parsed.value : null;
    };

    public constructor(options: LocalTimeFieldOptions = {})
    {
        super();
        if (options.format !== undefined)
        {
            DateTimeFieldParser.validateFormat(options.format);
        }
        this.parseFormat = options.format ?? null;
        this.precision = options.precision ?? "milliseconds";
    }

    public required(): LocalTimeField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as LocalTimeField<false, IsNullable>;
    }

    public optional(): LocalTimeField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as LocalTimeField<true, IsNullable>;
    }

    public nullable(): LocalTimeField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as LocalTimeField<IsOptional, true>;
    }

    public nullish(): LocalTimeField<true, true>
    {
        this.markNullish();
        return this as unknown as LocalTimeField<true, true>;
    }

    public default(value: LocalTime): LocalTimeField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as LocalTimeField<false, IsNullable>;
    }

    public after(bound: DateTimeComparand<LocalTime>): this
    {
        this.pushRule(new DateTimeAfterRule<LocalTime>(bound, this.parseStringBound, LocalTimeField.compareLocalTimes));
        return this;
    }

    public before(bound: DateTimeComparand<LocalTime>): this
    {
        this.pushRule(new DateTimeBeforeRule<LocalTime>(bound, this.parseStringBound, LocalTimeField.compareLocalTimes));
        return this;
    }

    public afterOrEqual(bound: DateTimeComparand<LocalTime>): this
    {
        this.pushRule(new DateTimeAfterOrEqualRule<LocalTime>(bound, this.parseStringBound, LocalTimeField.compareLocalTimes));
        return this;
    }

    public beforeOrEqual(bound: DateTimeComparand<LocalTime>): this
    {
        this.pushRule(new DateTimeBeforeOrEqualRule<LocalTime>(bound, this.parseStringBound, LocalTimeField.compareLocalTimes));
        return this;
    }

    public between(low: DateTimeComparand<LocalTime>, high: DateTimeComparand<LocalTime>, options?: DateTimeBetweenOptions): this
    {
        this.pushRule(new DateTimeBetweenRule<LocalTime>(low, high, this.parseStringBound, LocalTimeField.compareLocalTimes, options));
        return this;
    }

    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<LocalTime>>
    {
        if (rawValue === null || rawValue === undefined)
        {
            return await super.executeValidation(rawValue, context, errors, resolveNamedRule);
        }

        const coerced = this.coerceInput(rawValue);

        if (coerced === null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", "The :attribute field must be a valid time of day."));
            return { kind: "error" };
        }

        return await super.executeValidation(coerced, context, errors, resolveNamedRule);
    }

    private coerceInput(value: unknown): LocalTime | null
    {
        if (value instanceof LocalTime)
        {
            return value;
        }

        if (typeof value !== "string")
        {
            return null;
        }

        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToLocalTime(value, this.parseFormat, this.precision);
        }

        if (this.precision === "seconds" && ISO_TIME_HAS_FRACTIONAL_SECOND.test(value))
        {
            return null;
        }

        const parsed = LocalTime.tryParse(value);
        return parsed.isOk() ? parsed.value : null;
    }

    protected override checkType(value: unknown): string | null
    {
        if (!(value instanceof LocalTime))
        {
            return "The :attribute field must be a valid time of day.";
        }

        return null;
    }

    protected override cloneEmpty(): LocalTimeField<IsOptional, IsNullable>
    {
        const options: LocalTimeFieldOptions = { precision: this.precision };

        if (this.parseFormat !== null)
        {
            return new LocalTimeField<IsOptional, IsNullable>({ ...options, format: this.parseFormat });
        }

        return new LocalTimeField<IsOptional, IsNullable>(options);
    }

    private static compareLocalTimes(left: LocalTime, right: LocalTime): -1 | 0 | 1
    {
        return left.compareTo(right);
    }
}
