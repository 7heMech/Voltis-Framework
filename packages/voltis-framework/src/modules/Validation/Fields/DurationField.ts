import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { Duration } from "voltis/datetime";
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

export type DurationFieldOptions = {
    /**
     * When `false`, durations carrying year or month components are
     * rejected. Useful for fields that represent a fixed wall-clock
     * length (e.g. a session timeout) where calendar units would be
     * meaningless. Defaults to `true` — every well-formed ISO
     * duration is accepted.
     */
    readonly allowCalendarUnits?: boolean;
};

/**
 * Chainable validator for `Duration` — an immutable length of time.
 * Accepts ISO 8601 duration strings (`P1DT2H`, `PT15M`, `-P1D`).
 * The duration parser is strict; there is no `{ format }` override
 * (ISO 8601 duration is the only wire format the type supports).
 *
 * Comparison rules treat calendar units approximately — see
 * `Duration.compareTo` for the exact semantics.
 */
export class DurationField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<Duration, IsOptional, IsNullable>
{
    private readonly allowCalendarUnits: boolean;

    public constructor(options: DurationFieldOptions = {})
    {
        super();
        this.allowCalendarUnits = options.allowCalendarUnits ?? true;
    }

    public required(): DurationField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as DurationField<false, IsNullable>;
    }

    public optional(): DurationField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as DurationField<true, IsNullable>;
    }

    public nullable(): DurationField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as DurationField<IsOptional, true>;
    }

    public nullish(): DurationField<true, true>
    {
        this.markNullish();
        return this as unknown as DurationField<true, true>;
    }

    public default(value: Duration): DurationField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as DurationField<false, IsNullable>;
    }

    public after(bound: DateTimeComparand<Duration>): this
    {
        this.pushRule(new DateTimeAfterRule<Duration>(bound, DurationField.parseStringBound, DurationField.compareDurations));
        return this;
    }

    public before(bound: DateTimeComparand<Duration>): this
    {
        this.pushRule(new DateTimeBeforeRule<Duration>(bound, DurationField.parseStringBound, DurationField.compareDurations));
        return this;
    }

    public afterOrEqual(bound: DateTimeComparand<Duration>): this
    {
        this.pushRule(new DateTimeAfterOrEqualRule<Duration>(bound, DurationField.parseStringBound, DurationField.compareDurations));
        return this;
    }

    public beforeOrEqual(bound: DateTimeComparand<Duration>): this
    {
        this.pushRule(new DateTimeBeforeOrEqualRule<Duration>(bound, DurationField.parseStringBound, DurationField.compareDurations));
        return this;
    }

    public between(low: DateTimeComparand<Duration>, high: DateTimeComparand<Duration>, options?: DateTimeBetweenOptions): this
    {
        this.pushRule(new DateTimeBetweenRule<Duration>(low, high, DurationField.parseStringBound, DurationField.compareDurations, options));
        return this;
    }

    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<Duration>>
    {
        if (rawValue === null || rawValue === undefined)
        {
            return await super.executeValidation(rawValue, context, errors, resolveNamedRule);
        }

        const coerced = this.coerceInput(rawValue);

        if (coerced === null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", "The :attribute field must be a valid ISO 8601 duration."));
            return { kind: "error" };
        }

        if (!this.allowCalendarUnits && coerced.hasCalendarUnits())
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "calendarUnits", "The :attribute field must not contain year or month components."));
            return { kind: "error" };
        }

        return await super.executeValidation(coerced, context, errors, resolveNamedRule);
    }

    private coerceInput(value: unknown): Duration | null
    {
        if (value instanceof Duration)
        {
            return value;
        }

        if (typeof value !== "string")
        {
            return null;
        }

        const parsed = Duration.tryParse(value);
        return parsed.isOk() ? parsed.value : null;
    }

    protected override checkType(value: unknown): string | null
    {
        if (!(value instanceof Duration))
        {
            return "The :attribute field must be a valid ISO 8601 duration.";
        }

        return null;
    }

    protected override cloneEmpty(): DurationField<IsOptional, IsNullable>
    {
        return new DurationField<IsOptional, IsNullable>({ allowCalendarUnits: this.allowCalendarUnits });
    }

    private static parseStringBound(input: string): Duration | null
    {
        const parsed = Duration.tryParse(input);
        return parsed.isOk() ? parsed.value : null;
    }

    private static compareDurations(left: Duration, right: Duration): -1 | 0 | 1
    {
        return left.compareTo(right);
    }
}
