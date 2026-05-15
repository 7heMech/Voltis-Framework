import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { Instant } from "voltis/datetime";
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

export type InstantFieldOptions = {
    /**
     * Voltis format token string used in place of the default
     * canonical ISO 8601 instant form. Tokens are documented in
     * `DateTime/Internal/FormatTokens.ts`.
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

    public constructor(options: InstantFieldOptions = {})
    {
        super();
        if (options.format !== undefined)
        {
            FormatTokens.validate(options.format);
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
        this.pushRule(new DateTimeAfterRule<Instant>(bound, InstantField.parseStringBound, InstantField.compareInstants));
        return this;
    }

    public before(bound: DateTimeComparand<Instant>): this
    {
        this.pushRule(new DateTimeBeforeRule<Instant>(bound, InstantField.parseStringBound, InstantField.compareInstants));
        return this;
    }

    public afterOrEqual(bound: DateTimeComparand<Instant>): this
    {
        this.pushRule(new DateTimeAfterOrEqualRule<Instant>(bound, InstantField.parseStringBound, InstantField.compareInstants));
        return this;
    }

    public beforeOrEqual(bound: DateTimeComparand<Instant>): this
    {
        this.pushRule(new DateTimeBeforeOrEqualRule<Instant>(bound, InstantField.parseStringBound, InstantField.compareInstants));
        return this;
    }

    public between(low: DateTimeComparand<Instant>, high: DateTimeComparand<Instant>, options?: DateTimeBetweenOptions): this
    {
        this.pushRule(new DateTimeBetweenRule<Instant>(low, high, InstantField.parseStringBound, InstantField.compareInstants, options));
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
            return InstantField.parseWithFormat(value, this.parseFormat, this.precision);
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

    private static parseStringBound(input: string): Instant | null
    {
        const parsed = Instant.tryFromIso(input);
        return parsed.isOk() ? parsed.value : null;
    }

    private static compareInstants(left: Instant, right: Instant): -1 | 0 | 1
    {
        return left.compareTo(right);
    }

    /**
     * Parses a string against a Voltis format token, interpreting the
     * resulting wall-clock fields as UTC to form an `Instant`. This
     * is the right semantics for canonical Instant inputs (UTC-anchored
     * by definition); for zone-aware parsing use `v.zonedDateTime` with
     * a format that includes a zone token.
     *
     * `precision` is honoured on this path the same way as the canonical
     * ISO path: when `'seconds'`, an input that resolved a non-zero
     * millisecond field is rejected (the adapter always populates
     * `millisecond`, defaulting to `0` when the format string carries
     * no fractional token).
     */
    private static parseWithFormat(input: string, format: string, precision: "seconds" | "milliseconds"): Instant | null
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
            const epochMilliseconds = LuxonAdapter.assembleUtcEpochMilliseconds(
                parsed.value.year,
                parsed.value.month,
                parsed.value.day,
                parsed.value.hour,
                parsed.value.minute,
                parsed.value.second,
                parsed.value.millisecond
            );
            return Instant.fromEpochMilliseconds(epochMilliseconds);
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
