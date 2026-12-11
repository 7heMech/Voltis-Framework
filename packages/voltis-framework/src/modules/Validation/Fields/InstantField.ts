import type { ErrorBag } from "#voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";
import { Instant } from "voltis/datetime";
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

export type InstantFieldOptions = {
    /**
     * Voltis format token string used in place of the default
     * canonical ISO 8601 instant form. The supported tokens are
     * documented in `docs/datetime/formatting.md`.
     *
     * Example: `{ format: "yyyy-MM-dd'T'HH:mm:ss xx" }` accepts
     * inputs like `"2024-05-09T12:00:00 +0100"`.
     */
    readonly format?: string;
    /**
     * Reject inputs whose precision is finer than this. With
     * `'seconds'`, an input like `"2024-05-09T12:00:00.123Z"` fails
     * even though it would otherwise parse. Defaults to
     * `'milliseconds'` — every well-formed ISO instant is accepted.
     */
    readonly precision?: "seconds" | "milliseconds";
};

const ISO_HAS_FRACTIONAL_SECOND = /\.\d+(?=Z|[+-]\d{2}:\d{2}$)/u;

/**
 * Chainable validator for `Instant` — a point on the global UTC
 * timeline. Accepts an ISO 8601 instant with offset (the canonical
 * form: `2024-05-09T12:00:00Z` or `2024-05-09T12:00:00+01:00`) by
 * default, or any Voltis format token via the `{ format }` option.
 *
 * Output is always an `Instant` instance. Strings are coerced through
 * the supplied format (or `Instant.fromIso`); existing `Instant`
 * inputs pass through unchanged. Other shapes (numbers, `Date`,
 * arbitrary objects) are rejected with a clean type error.
 */
export class InstantField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<Instant, IsOptional, IsNullable>
{
    private readonly parseFormat: string | null;
    private readonly precision: "seconds" | "milliseconds";

    /**
     * String-bound parser shared by every comparison rule (`after`,
     * `before`, `afterOrEqual`, `beforeOrEqual`, `between`). Bound to
     * the instance so it can honour the field's configured `format`
     * and `precision` — without this, `v.instant({ format: ... })
     * .after('09/05/2024')` would silently try to ISO-parse the bound
     * and surface a confusing "Cannot compare to :reference" error
     * instead of treating the string as a value in the configured
     * format. Mirrors the string-parse branch of {@link coerceInput}
     * exactly so input and bound parsing share one source of truth.
     */
    private readonly parseStringBound = (input: string): Instant | null =>
    {
        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToInstant(input, this.parseFormat, this.precision);
        }

        if (this.precision === "seconds" && ISO_HAS_FRACTIONAL_SECOND.test(input))
        {
            return null;
        }

        const parsed = Instant.tryFromIso(input);
        return parsed.isOk() ? parsed.value : null;
    };

    public constructor(options: InstantFieldOptions = {})
    {
        super();
        if (options.format !== undefined)
        {
            DateTimeFieldParser.validateFormat(options.format);
        }
        this.parseFormat = options.format ?? null;
        this.precision = options.precision ?? "milliseconds";
    }

    public required(): InstantField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as InstantField<false, IsNullable>;
    }

    public optional(): InstantField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as InstantField<true, IsNullable>;
    }

    public nullable(): InstantField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as InstantField<IsOptional, true>;
    }

    public nullish(): InstantField<true, true>
    {
        this.markNullish();
        return this as unknown as InstantField<true, true>;
    }

    public default(value: Instant): InstantField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as InstantField<false, IsNullable>;
    }

    public after(bound: DateTimeComparand<Instant>): this
    {
        this.pushRule(new DateTimeAfterRule<Instant>(bound, this.parseStringBound, InstantField.compareInstants));
        return this;
    }

    public before(bound: DateTimeComparand<Instant>): this
    {
        this.pushRule(new DateTimeBeforeRule<Instant>(bound, this.parseStringBound, InstantField.compareInstants));
        return this;
    }

    public afterOrEqual(bound: DateTimeComparand<Instant>): this
    {
        this.pushRule(new DateTimeAfterOrEqualRule<Instant>(bound, this.parseStringBound, InstantField.compareInstants));
        return this;
    }

    public beforeOrEqual(bound: DateTimeComparand<Instant>): this
    {
        this.pushRule(new DateTimeBeforeOrEqualRule<Instant>(bound, this.parseStringBound, InstantField.compareInstants));
        return this;
    }

    public between(low: DateTimeComparand<Instant>, high: DateTimeComparand<Instant>, options?: DateTimeBetweenOptions): this
    {
        this.pushRule(new DateTimeBetweenRule<Instant>(low, high, this.parseStringBound, InstantField.compareInstants, options));
        return this;
    }

    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<Instant>>
    {
        if (rawValue === null || rawValue === undefined)
        {
            return await super.executeValidation(rawValue, context, errors, resolveNamedRule);
        }

        const coerced = this.coerceInput(rawValue);

        if (coerced === null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", "The :attribute field must be a valid ISO 8601 instant."));
            return { kind: "error" };
        }

        return await super.executeValidation(coerced, context, errors, resolveNamedRule);
    }

    private coerceInput(value: unknown): Instant | null
    {
        if (value instanceof Instant)
        {
            return value;
        }

        if (typeof value !== "string")
        {
            return null;
        }

        if (this.parseFormat !== null)
        {
            return DateTimeFieldParser.parseToInstant(value, this.parseFormat, this.precision);
        }

        if (this.precision === "seconds" && ISO_HAS_FRACTIONAL_SECOND.test(value))
        {
            return null;
        }

        const parsed = Instant.tryFromIso(value);
        return parsed.isOk() ? parsed.value : null;
    }

    protected override checkType(value: unknown): string | null
    {
        if (!(value instanceof Instant))
        {
            return "The :attribute field must be a valid ISO 8601 instant.";
        }

        return null;
    }

    protected override cloneEmpty(): InstantField<IsOptional, IsNullable>
    {
        const options: InstantFieldOptions = { precision: this.precision };

        if (this.parseFormat !== null)
        {
            return new InstantField<IsOptional, IsNullable>({ ...options, format: this.parseFormat });
        }

        return new InstantField<IsOptional, IsNullable>(options);
    }

    private static compareInstants(left: Instant, right: Instant): -1 | 0 | 1
    {
        return left.compareTo(right);
    }
}
