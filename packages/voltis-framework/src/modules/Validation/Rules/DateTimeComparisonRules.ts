import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import { describeComparand } from "@voltis/modules/Validation/Helpers/resolveRefOrValue";
import { resolveDateTimeBound } from "@voltis/modules/Validation/Helpers/resolveDateTimeBound";
import { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import type { DateTimeBetweenOptions } from "@voltis/modules/Validation/Types/DateTimeBetweenOptions";
import type { DateTimeComparand } from "@voltis/modules/Validation/Types/DateTimeComparand";
import type { DateTimeComparer } from "@voltis/modules/Validation/Types/DateTimeComparer";
import type { DateTimeParser } from "@voltis/modules/Validation/Types/DateTimeParser";

/**
 * Shared comparison rules for datetime field validators (`after`,
 * `before`, `afterOrEqual`, `beforeOrEqual`, `between`).
 *
 * The rules are parameterised by the target type's parser and comparer
 * so all six datetime fields — `InstantField`, `LocalDateField`,
 * `LocalTimeField`, `LocalDateTimeField`, `ZonedDateTimeField`,
 * `DurationField` — reuse this single rule family instead of each
 * shipping its own `AfterRule`, `BeforeRule`, etc.
 *
 * Each rule:
 *  - Resolves a `FieldReference` bound through the runtime context
 *    (so `.after(v.ref('startsAt'))` lookups walk the validated
 *    payload).
 *  - Coerces an ISO-string bound by calling the supplied parser
 *    once. A failed parse surfaces as a clean validation failure
 *    rather than a runtime crash.
 *  - Defers to the supplied `compareTo` for the actual ordering, so
 *    semantic correctness lives on the datetime type and never
 *    duplicates here.
 */

export class DateTimeAfterRule<ValueType> implements ValidationRule<ValueType>
{
    public readonly name: string = "after";

    public constructor(
        private readonly bound: DateTimeComparand<ValueType>,
        private readonly parser: DateTimeParser<ValueType>,
        private readonly comparer: DateTimeComparer<ValueType>
    )
    {
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.bound) };
    }

    public validate(value: ValueType, context: ValidationContext): RuleResult
    {
        const resolvedBound = resolveDateTimeBound(this.bound, this.parser, context);

        if (resolvedBound === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (this.comparer(value, resolvedBound) <= 0)
        {
            return "Must be after :reference.";
        }

        return true;
    }
}

export class DateTimeBeforeRule<ValueType> implements ValidationRule<ValueType>
{
    public readonly name: string = "before";

    public constructor(
        private readonly bound: DateTimeComparand<ValueType>,
        private readonly parser: DateTimeParser<ValueType>,
        private readonly comparer: DateTimeComparer<ValueType>
    )
    {
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.bound) };
    }

    public validate(value: ValueType, context: ValidationContext): RuleResult
    {
        const resolvedBound = resolveDateTimeBound(this.bound, this.parser, context);

        if (resolvedBound === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (this.comparer(value, resolvedBound) >= 0)
        {
            return "Must be before :reference.";
        }

        return true;
    }
}

export class DateTimeAfterOrEqualRule<ValueType> implements ValidationRule<ValueType>
{
    public readonly name: string = "afterOrEqual";

    public constructor(
        private readonly bound: DateTimeComparand<ValueType>,
        private readonly parser: DateTimeParser<ValueType>,
        private readonly comparer: DateTimeComparer<ValueType>
    )
    {
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.bound) };
    }

    public validate(value: ValueType, context: ValidationContext): RuleResult
    {
        const resolvedBound = resolveDateTimeBound(this.bound, this.parser, context);

        if (resolvedBound === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (this.comparer(value, resolvedBound) < 0)
        {
            return "Must be on or after :reference.";
        }

        return true;
    }
}

export class DateTimeBeforeOrEqualRule<ValueType> implements ValidationRule<ValueType>
{
    public readonly name: string = "beforeOrEqual";

    public constructor(
        private readonly bound: DateTimeComparand<ValueType>,
        private readonly parser: DateTimeParser<ValueType>,
        private readonly comparer: DateTimeComparer<ValueType>
    )
    {
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.bound) };
    }

    public validate(value: ValueType, context: ValidationContext): RuleResult
    {
        const resolvedBound = resolveDateTimeBound(this.bound, this.parser, context);

        if (resolvedBound === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (this.comparer(value, resolvedBound) > 0)
        {
            return "Must be on or before :reference.";
        }

        return true;
    }
}

export class DateTimeBetweenRule<ValueType> implements ValidationRule<ValueType>
{
    public readonly name: string = "between";

    public constructor(
        private readonly low: DateTimeComparand<ValueType>,
        private readonly high: DateTimeComparand<ValueType>,
        private readonly parser: DateTimeParser<ValueType>,
        private readonly comparer: DateTimeComparer<ValueType>,
        private readonly options: DateTimeBetweenOptions = {}
    )
    {
        // Schema-time guard against inverted ranges when both bounds
        // are concrete typed instances. String bounds (parsed at
        // runtime) and `FieldReference` bounds (resolved at runtime)
        // are intentionally skipped — their effective value isn't
        // known until validation runs, and the runtime path already
        // surfaces a parse / comparison failure as a clean rule
        // outcome.
        if (low instanceof FieldReference || high instanceof FieldReference)
        {
            return;
        }

        if (typeof low === "string" || typeof high === "string")
        {
            return;
        }

        if (comparer(low as ValueType, high as ValueType) > 0)
        {
            // Include the rendered bound values so a developer who
            // typed two literal bounds out of order can see *which*
            // values are inverted without rerunning under a debugger.
            // Matches the `low (X) must not exceed high (Y)` shape
            // used by `BetweenValueRule` / `BetweenLengthArrayRule`.
            //
            // `toString()` on the precision-bearing datetime types
            // (`Instant`, `LocalTime`, `LocalDateTime`,
            // `ZonedDateTime`) reads `datetime.iso.precision` from
            // the global config, but this throw runs at schema-build
            // time — which can happen at module load, before the
            // Application has bootstrapped Config. Calling
            // `toIso({ precision: 'milliseconds' })` explicitly
            // sidesteps the config read; `LocalDate` and `Duration`
            // ignore the unused precision option silently.
            throw new Error(
                `DateTimeBetweenRule received an inverted range: ` +
                `low (${DateTimeBetweenRule.renderBoundForMessage(low)}) must not exceed high (${DateTimeBetweenRule.renderBoundForMessage(high)}).`
            );
        }
    }

    private static renderBoundForMessage(value: unknown): string
    {
        if (value !== null && typeof value === "object" && "toIso" in value)
        {
            const renderable = value as { toIso: (options?: { precision: "milliseconds" }) => string };
            return renderable.toIso({ precision: "milliseconds" });
        }

        return String(value);
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: describeComparand(this.low), max: describeComparand(this.high) };
    }

    public validate(value: ValueType, context: ValidationContext): RuleResult
    {
        const resolvedLow = resolveDateTimeBound(this.low, this.parser, context);
        const resolvedHigh = resolveDateTimeBound(this.high, this.parser, context);

        if (resolvedLow === null || resolvedHigh === null)
        {
            return "Cannot compare to :min and :max because one or both are not provided.";
        }

        const inclusive = this.options.inclusive ?? true;
        const lowComparison = this.comparer(value, resolvedLow);
        const highComparison = this.comparer(value, resolvedHigh);

        if (lowComparison < 0)
        {
            return "Must be between :min and :max.";
        }

        if (inclusive ? highComparison > 0 : highComparison >= 0)
        {
            return "Must be between :min and :max.";
        }

        return true;
    }
}
