import type { ErrorBag } from "#voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";
import { ZonedDateTime } from "voltis/datetime";
import { DateTimeFieldParser } from "#voltis/modules/Validation/Internal/DateTimeFieldParser";
import { type FieldValidationOutcome, FieldValidator, type NamedRuleResolver } from "#voltis/modules/Validation/FieldValidator";
import {
    DateTimeAfterOrEqualRule,
    DateTimeAfterRule,
    DateTimeBeforeOrEqualRule,
    DateTimeBeforeRule,
    DateTimeBetweenRule,
} from "#voltis/modules/Validation/Rules/DateTimeComparisonRules";
import type { DateTimeBetweenOptions } from "#voltis/modules/Validation/Types/DateTimeBetweenOptions";
import type { DateTimeComparand } from "#voltis/modules/Validation/Types/DateTimeComparand";

export type ZonedDateTimeFieldOptions = {
    readonly format?: string;
    /**
     * When `true`, inputs must carry the `[IANA/Zone]` bracket suffix
     * (the TC39 Temporal canonical form). Useful when the application
     * needs round-trippable zone identity rather than a synthetic
     * `UTC` fallback. Defaults to `false`.
     *
     * The constraint applies to **all** parse paths — both the
     * canonical ISO parser and the custom-`format` parser respect
     * the requirement. When supplied alongside `format`, the bracket
     * zone is extracted from the input and used as the resulting
     * `ZonedDateTime`'s zone (the format only owns the wall-clock
     * fields). An input that includes a malformed or non-canonical
     * bracket zone is rejected as a type error.
     */
    readonly requireZoneSuffix?: boolean;
};

/**
 * Chainable validator for `ZonedDateTime` — a global moment carried
 * alongside an IANA zone. Accepts ISO 8601 with offset (`Z` or
 * `±HH:MM`) by default, with the bracket suffix optional. Set
 * `{ requireZoneSuffix: true }` to insist on the bracket form.
 */
export class ZonedDateTimeField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<ZonedDateTime, IsOptional, IsNullable>
{
    private readonly parseFormat: string | null;
    private readonly requireZoneSuffix: boolean;

    /**
     * String-bound parser shared by every comparison rule (`after`,
     * `before`, `afterOrEqual`, `beforeOrEqual`, `between`). Bound to
     * the instance so it can honour the field's configured `format`
     * and `requireZoneSuffix`. Mirrors the string-parse branch of
     * {@link coerceInput} exactly so input and bound parsing share
     * one source of truth — a bound that fails the field's own input
     * rules cannot silently slip through as ISO.
     */
    private readonly parseStringBound = (input: string): ZonedDateTime | null =>
    {
        if (this.requireZoneSuffix && !DateTimeFieldParser.hasZoneBracket(input))
        {
            return null;
        }

        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToZonedDateTime(input, this.parseFormat);
        }

        const parsed = ZonedDateTime.tryFromIso(input);
        return parsed.isOk() ? parsed.value : null;
    };

    public constructor(options: ZonedDateTimeFieldOptions = {})
    {
        super();
        if (options.format !== undefined)
        {
            DateTimeFieldParser.validateFormat(options.format);
        }
        this.parseFormat = options.format ?? null;
        this.requireZoneSuffix = options.requireZoneSuffix ?? false;
    }

    public required(): ZonedDateTimeField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as ZonedDateTimeField<false, IsNullable>;
    }

    public optional(): ZonedDateTimeField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as ZonedDateTimeField<true, IsNullable>;
    }

    public nullable(): ZonedDateTimeField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as ZonedDateTimeField<IsOptional, true>;
    }

    public nullish(): ZonedDateTimeField<true, true>
    {
        this.markNullish();
        return this as unknown as ZonedDateTimeField<true, true>;
    }

    public default(value: ZonedDateTime): ZonedDateTimeField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as ZonedDateTimeField<false, IsNullable>;
    }

    public after(bound: DateTimeComparand<ZonedDateTime>): this
    {
        this.pushRule(new DateTimeAfterRule<ZonedDateTime>(bound, this.parseStringBound, ZonedDateTimeField.compareZonedDateTimes));
        return this;
    }

    public before(bound: DateTimeComparand<ZonedDateTime>): this
    {
        this.pushRule(new DateTimeBeforeRule<ZonedDateTime>(bound, this.parseStringBound, ZonedDateTimeField.compareZonedDateTimes));
        return this;
    }

    public afterOrEqual(bound: DateTimeComparand<ZonedDateTime>): this
    {
        this.pushRule(new DateTimeAfterOrEqualRule<ZonedDateTime>(bound, this.parseStringBound, ZonedDateTimeField.compareZonedDateTimes));
        return this;
    }

    public beforeOrEqual(bound: DateTimeComparand<ZonedDateTime>): this
    {
        this.pushRule(new DateTimeBeforeOrEqualRule<ZonedDateTime>(bound, this.parseStringBound, ZonedDateTimeField.compareZonedDateTimes));
        return this;
    }

    public between(low: DateTimeComparand<ZonedDateTime>, high: DateTimeComparand<ZonedDateTime>, options?: DateTimeBetweenOptions): this
    {
        this.pushRule(new DateTimeBetweenRule<ZonedDateTime>(low, high, this.parseStringBound, ZonedDateTimeField.compareZonedDateTimes, options));
        return this;
    }

    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<ZonedDateTime>>
    {
        if (rawValue === null || rawValue === undefined)
        {
            return await super.executeValidation(rawValue, context, errors, resolveNamedRule);
        }

        const coerced = this.coerceInput(rawValue);

        if (coerced === null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", "The :attribute field must be a valid zoned datetime."));
            return { kind: "error" };
        }

        return await super.executeValidation(coerced, context, errors, resolveNamedRule);
    }

    private coerceInput(value: unknown): ZonedDateTime | null
    {
        if (value instanceof ZonedDateTime)
        {
            return value;
        }

        if (typeof value !== "string")
        {
            return null;
        }

        // `requireZoneSuffix` is a constraint on the raw input shape
        // — it must be enforced before we branch on which parser
        // runs. A previous version of this method applied it only
        // on the ISO path, which meant a caller passing both
        // `{ format, requireZoneSuffix: true }` silently dropped
        // the suffix requirement.
        if (this.requireZoneSuffix && !DateTimeFieldParser.hasZoneBracket(value))
        {
            return null;
        }

        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToZonedDateTime(value, this.parseFormat);
        }

        const parsed = ZonedDateTime.tryFromIso(value);
        return parsed.isOk() ? parsed.value : null;
    }

    protected override checkType(value: unknown): string | null
    {
        if (!(value instanceof ZonedDateTime))
        {
            return "The :attribute field must be a valid zoned datetime.";
        }

        return null;
    }

    protected override cloneEmpty(): ZonedDateTimeField<IsOptional, IsNullable>
    {
        const options: ZonedDateTimeFieldOptions = { requireZoneSuffix: this.requireZoneSuffix };

        if (this.parseFormat !== null)
        {
            return new ZonedDateTimeField<IsOptional, IsNullable>({ ...options, format: this.parseFormat });
        }

        return new ZonedDateTimeField<IsOptional, IsNullable>(options);
    }

    private static compareZonedDateTimes(left: ZonedDateTime, right: ZonedDateTime): -1 | 0 | 1
    {
        return left.compareTo(right);
    }
}
