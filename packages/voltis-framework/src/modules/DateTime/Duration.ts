import { Instant } from "#voltis/modules/DateTime/Instant";
import { InvalidDurationError } from "#voltis/modules/DateTime/Errors/InvalidDurationError";
import { UnsupportedDurationUnitError } from "#voltis/modules/DateTime/Errors/UnsupportedDurationUnitError";
import { IsoParser } from "#voltis/modules/DateTime/Internal/IsoParser";
import type { DurationFields, DurationFieldsSnapshot } from "#voltis/modules/DateTime/Types/DurationFields";
import { Result } from "#voltis/modules/Utilities/Result/Result";

/**
 * A unit accepted by `Duration.total(...)` for lossy single-unit
 * reduction. Calendar units (years, months) are converted using
 * fixed-length approximations — see `Duration.total` for the
 * constants.
 */
export type DurationUnit =
    | "years"
    | "months"
    | "weeks"
    | "days"
    | "hours"
    | "minutes"
    | "seconds"
    | "milliseconds";

const MILLISECONDS_PER_SECOND = 1_000;
const MILLISECONDS_PER_MINUTE = 60 * MILLISECONDS_PER_SECOND;
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE;
const MILLISECONDS_PER_DAY = 24 * MILLISECONDS_PER_HOUR;
const MILLISECONDS_PER_WEEK = 7 * MILLISECONDS_PER_DAY;

/**
 * Approximation constants for calendar units.
 *
 * A month has no fixed length — it can be 28, 29, 30, or 31 days
 * depending on the calendar. A year has 365 or 366 days. When
 * reducing a calendar-bearing duration to a single fixed-length unit
 * via `.total(unit)`, the framework substitutes these averages so
 * the call has a defined answer.
 *
 * These constants are **lossy** — `Duration.ofMonths(1).total('hours')`
 * is an approximation, not "the number of hours in this specific
 * month." For calendar-correct answers, apply the duration to an
 * `Instant` or `ZonedDateTime` (which knows the actual calendar
 * context) and subtract.
 *
 * Values are the Gregorian averages: 365.2425 days per year (mean
 * Gregorian year), 30.436875 days per month (year / 12).
 */
const AVERAGE_DAYS_PER_YEAR = 365.2425;
const AVERAGE_DAYS_PER_MONTH = AVERAGE_DAYS_PER_YEAR / 12;

/**
 * Immutable length of time backed by a `DurationFields` bag.
 *
 * `Duration` is calendar-aware — it can carry months and years as
 * first-class fields, which preserves intent on the wire
 * (`P1M` stays `P1M`) and lets `Instant.plus(duration)` and
 * `ZonedDateTime.plus(duration)` apply the duration with the right
 * calendar semantics. Fixed-length conversions (`toMillis`,
 * `toSeconds`) reject calendar units explicitly because they have no
 * unambiguous length in milliseconds — see
 * {@link UnsupportedDurationUnitError}.
 *
 * Every "mutating-looking" method returns a new `Duration`; the
 * original is never modified.
 */
export class Duration
{
    public static readonly displayName: string = "Duration";

    /** A duration of zero length. Useful as a fold seed. */
    public static readonly ZERO: Duration = new Duration({});

    private readonly fields: Required<DurationFields>;

    private constructor(fields: DurationFields)
    {
        const resolved: Required<DurationFields> = {
            years: fields.years ?? 0,
            months: fields.months ?? 0,
            weeks: fields.weeks ?? 0,
            days: fields.days ?? 0,
            hours: fields.hours ?? 0,
            minutes: fields.minutes ?? 0,
            seconds: fields.seconds ?? 0,
            milliseconds: fields.milliseconds ?? 0,
        };

        Duration.validateFields(resolved);

        this.fields = resolved;
    }

    /**
     * Enforces the two invariants every `Duration` must satisfy:
     *
     *  1. **Finiteness.** Every field value must be a finite number.
     *     A `NaN` or `±Infinity` field would propagate through
     *     `Instant.plus(duration)` and produce a non-finite epoch,
     *     bypassing `Instant.assertFiniteEpoch` and corrupting every
     *     downstream operation (`toIso`, `atZone`, comparisons).
     *
     *  2. **Sign uniformity.** All non-zero fields must share the
     *     same sign. A mixed-sign bag like `{ years: 1, hours: -1 }`
     *     has no unambiguous ISO 8601 rendering — `abs()` operates
     *     on the duration's *total*, so `toIso()` on a mixed-sign
     *     bag could produce output like `P1YT-1H` that no compliant
     *     parser will accept.
     *
     * Both rules match TC39 Temporal's `Duration` construction
     * contract. Enforcement happens at the one private constructor
     * seam, which means every public factory (`of`, `ofHours`, ...,
     * `tryParse`) and every arithmetic operation (`plus`, `minus`,
     * `negated`, `multipliedBy`, `dividedBy`) is covered without
     * each having to re-validate.
     *
     * Violations throw `RangeError` — the same exception type the
     * rest of the DateTime module uses for invalid construction
     * arguments (see `LocalDate.of`, `LocalTime.of`, etc.).
     */
    private static validateFields(fields: Required<DurationFields>): void
    {
        let observedSign: -1 | 1 | null = null;
        let observedFieldName: string | null = null;

        for (const [name, value] of Object.entries(fields))
        {
            if (!Number.isFinite(value))
            {
                throw new RangeError(
                    `Duration field '${name}' must be a finite number; received ${value}.`
                );
            }

            // `value === 0` matches both `+0` and `-0` (JS spec), so
            // `negated()` of a zero-valued field doesn't accidentally
            // trip the sign check.
            if (value === 0)
            {
                continue;
            }

            const sign: -1 | 1 = value > 0 ? 1 : -1;

            if (observedSign === null)
            {
                observedSign = sign;
                observedFieldName = name;
                continue;
            }

            if (sign !== observedSign)
            {
                throw new RangeError(
                    `Duration fields must share a uniform sign; ` +
                    `'${observedFieldName}'=${fields[observedFieldName as keyof DurationFields]} ` +
                    `(${observedSign > 0 ? "positive" : "negative"}) conflicts with ` +
                    `'${name}'=${value} (${sign > 0 ? "positive" : "negative"}).`
                );
            }
        }
    }

    public static of(fields: DurationFields): Duration
    {
        return new Duration(fields);
    }

    public static ofMilliseconds(milliseconds: number): Duration
    {
        return new Duration({ milliseconds: milliseconds });
    }

    public static ofSeconds(seconds: number): Duration
    {
        return new Duration({ seconds: seconds });
    }

    public static ofMinutes(minutes: number): Duration
    {
        return new Duration({ minutes: minutes });
    }

    public static ofHours(hours: number): Duration
    {
        return new Duration({ hours: hours });
    }

    public static ofDays(days: number): Duration
    {
        return new Duration({ days: days });
    }

    public static ofWeeks(weeks: number): Duration
    {
        return new Duration({ weeks: weeks });
    }

    public static ofMonths(months: number): Duration
    {
        return new Duration({ months: months });
    }

    public static ofYears(years: number): Duration
    {
        return new Duration({ years: years });
    }

    /**
     * Parses an ISO 8601 duration string (`'P1DT2H'`, `'PT15M'`,
     * `'P3M'`, `'-P1D'`, etc.). Throws {@link InvalidDurationError}
     * on a malformed input. Use {@link tryParse} when failure is part
     * of the API surface.
     */
    public static parse(input: string): Duration
    {
        const result = Duration.tryParse(input);

        if (result.isError())
        {
            throw result.error;
        }

        return result.value;
    }

    public static tryParse(input: string): Result<Duration, InvalidDurationError>
    {
        const parsed = IsoParser.parseDuration(input);

        if (parsed.isError())
        {
            return Result.error(parsed.error);
        }

        return Result.ok(new Duration(parsed.value));
    }

    /**
     * Returns the wall-clock difference between two instants as a
     * `Duration` of fixed-length units only (no calendar units —
     * "between two instants" has no calendar context).
     *
     * The result carries all elapsed time in the `milliseconds`
     * field; call `.total('hours')` or similar to read it in a
     * single larger unit.
     */
    public static between(start: Instant, end: Instant): Duration
    {
        return Duration.ofMilliseconds(end.toEpochMilliseconds() - start.toEpochMilliseconds());
    }

    public get years(): number
    {
        return this.fields.years;
    }

    public get months(): number
    {
        return this.fields.months;
    }

    public get weeks(): number
    {
        return this.fields.weeks;
    }

    public get days(): number
    {
        return this.fields.days;
    }

    public get hours(): number
    {
        return this.fields.hours;
    }

    public get minutes(): number
    {
        return this.fields.minutes;
    }

    public get seconds(): number
    {
        return this.fields.seconds;
    }

    public get milliseconds(): number
    {
        return this.fields.milliseconds;
    }

    /**
     * Returns the raw field bag as a fresh, caller-owned snapshot —
     * every field present and mutable, so the docblock's promise is
     * backed by the type: editing the snapshot never affects this
     * `Duration`.
     */
    public toFields(): DurationFieldsSnapshot
    {
        return { ...this.fields };
    }

    public plus(other: Duration): Duration
    {
        return new Duration({
            years: this.fields.years + other.fields.years,
            months: this.fields.months + other.fields.months,
            weeks: this.fields.weeks + other.fields.weeks,
            days: this.fields.days + other.fields.days,
            hours: this.fields.hours + other.fields.hours,
            minutes: this.fields.minutes + other.fields.minutes,
            seconds: this.fields.seconds + other.fields.seconds,
            milliseconds: this.fields.milliseconds + other.fields.milliseconds,
        });
    }

    public minus(other: Duration): Duration
    {
        return this.plus(other.negated());
    }

    public negated(): Duration
    {
        return new Duration({
            years: -this.fields.years,
            months: -this.fields.months,
            weeks: -this.fields.weeks,
            days: -this.fields.days,
            hours: -this.fields.hours,
            minutes: -this.fields.minutes,
            seconds: -this.fields.seconds,
            milliseconds: -this.fields.milliseconds,
        });
    }

    public abs(): Duration
    {
        if (!this.isNegative())
        {
            return this;
        }

        return this.negated();
    }

    public multipliedBy(scalar: number): Duration
    {
        return new Duration({
            years: this.fields.years * scalar,
            months: this.fields.months * scalar,
            weeks: this.fields.weeks * scalar,
            days: this.fields.days * scalar,
            hours: this.fields.hours * scalar,
            minutes: this.fields.minutes * scalar,
            seconds: this.fields.seconds * scalar,
            milliseconds: this.fields.milliseconds * scalar,
        });
    }

    public dividedBy(scalar: number): Duration
    {
        if (scalar === 0)
        {
            throw new RangeError("Cannot divide a Duration by zero.");
        }

        return this.multipliedBy(1 / scalar);
    }

    /**
     * Reduces a calendar-free duration to total milliseconds. Throws
     * {@link UnsupportedDurationUnitError} when the duration carries
     * year or month components — they have no fixed length in
     * milliseconds. Use {@link total} for an explicit lossy
     * reduction, or apply the duration to an `Instant` and subtract.
     */
    public toMilliseconds(): number
    {
        if (this.hasCalendarUnits())
        {
            throw new UnsupportedDurationUnitError("toMilliseconds");
        }

        return this.totalFixedLengthMilliseconds();
    }

    public toSeconds(): number
    {
        if (this.hasCalendarUnits())
        {
            throw new UnsupportedDurationUnitError("toSeconds");
        }

        return this.totalFixedLengthMilliseconds() / MILLISECONDS_PER_SECOND;
    }

    /**
     * Total length of this duration expressed in a single unit.
     * Calendar-bearing fields (years, months) are converted using
     * fixed-length Gregorian averages (see {@link AVERAGE_DAYS_PER_YEAR}),
     * so this answer is **lossy** for any duration with calendar
     * units; for a calendar-correct figure, apply the duration to an
     * `Instant` / `ZonedDateTime` and subtract.
     *
     * Named after TC39 Temporal's `Duration.prototype.total({unit})`
     * — the Voltis API is deliberately aligned so the eventual
     * Temporal migration is a swap, not a rewrite.
     */
    public total(unit: DurationUnit): number
    {
        const totalMilliseconds = this.totalApproximateMilliseconds();

        if (unit === "milliseconds")
        {
            return totalMilliseconds;
        }

        if (unit === "seconds")
        {
            return totalMilliseconds / MILLISECONDS_PER_SECOND;
        }

        if (unit === "minutes")
        {
            return totalMilliseconds / MILLISECONDS_PER_MINUTE;
        }

        if (unit === "hours")
        {
            return totalMilliseconds / MILLISECONDS_PER_HOUR;
        }

        if (unit === "days")
        {
            return totalMilliseconds / MILLISECONDS_PER_DAY;
        }

        if (unit === "weeks")
        {
            return totalMilliseconds / MILLISECONDS_PER_WEEK;
        }

        if (unit === "months")
        {
            return totalMilliseconds / (AVERAGE_DAYS_PER_MONTH * MILLISECONDS_PER_DAY);
        }

        return totalMilliseconds / (AVERAGE_DAYS_PER_YEAR * MILLISECONDS_PER_DAY);
    }

    public isZero(): boolean
    {
        return this.fields.years === 0
            && this.fields.months === 0
            && this.fields.weeks === 0
            && this.fields.days === 0
            && this.fields.hours === 0
            && this.fields.minutes === 0
            && this.fields.seconds === 0
            && this.fields.milliseconds === 0;
    }

    public isNegative(): boolean
    {
        return this.totalApproximateMilliseconds() < 0;
    }

    public isPositive(): boolean
    {
        return this.totalApproximateMilliseconds() > 0;
    }

    public hasCalendarUnits(): boolean
    {
        return this.fields.years !== 0 || this.fields.months !== 0;
    }

    /**
     * Strict equality — every field must match. Two durations that
     * represent the same elapsed time but differ in their field
     * structure (e.g. `P7D` vs `P1W`) are **not** equal under this
     * comparison. Use `.total('milliseconds')` for length-based
     * equality.
     */
    public equals(other: Duration): boolean
    {
        return this.fields.years === other.fields.years
            && this.fields.months === other.fields.months
            && this.fields.weeks === other.fields.weeks
            && this.fields.days === other.fields.days
            && this.fields.hours === other.fields.hours
            && this.fields.minutes === other.fields.minutes
            && this.fields.seconds === other.fields.seconds
            && this.fields.milliseconds === other.fields.milliseconds;
    }

    /**
     * Three-way comparison by approximated total milliseconds.
     * Calendar units use the fixed-length averages documented on
     * {@link total}, so two durations with calendar components compare
     * approximately — never use this for billing periods.
     */
    public compareTo(other: Duration): -1 | 0 | 1
    {
        const left = this.totalApproximateMilliseconds();
        const right = other.totalApproximateMilliseconds();

        if (left < right)
        {
            return -1;
        }

        if (left > right)
        {
            return 1;
        }

        return 0;
    }

    /**
     * ISO 8601 duration string. Zero is `"PT0S"` by convention so
     * downstream parsers that reject the bare `"P"` form still
     * accept it.
     */
    public toIso(): string
    {
        if (this.isZero())
        {
            return "PT0S";
        }

        const absolute = this.abs();
        const datePortion = Duration.renderDatePortion(absolute.fields);
        const timePortion = Duration.renderTimePortion(absolute.fields);
        const sign = this.isNegative() ? "-" : "";

        if (timePortion === "")
        {
            return `${sign}P${datePortion}`;
        }

        return `${sign}P${datePortion}T${timePortion}`;
    }

    /**
     * English-only human-readable form, e.g.
     * `"1 day 2 hours 30 minutes"`. Zero-valued fields are omitted.
     * Returns `"0 seconds"` for the zero duration.
     *
     * Locale-aware variants are out of scope for v1 — see the
     * deferred i18n decision in the DateTime plan.
     */
    public toHuman(): string
    {
        if (this.isZero())
        {
            return "0 seconds";
        }

        const segments: string[] = [];
        Duration.pushHumanSegment(segments, this.fields.years, "year", "years");
        Duration.pushHumanSegment(segments, this.fields.months, "month", "months");
        Duration.pushHumanSegment(segments, this.fields.weeks, "week", "weeks");
        Duration.pushHumanSegment(segments, this.fields.days, "day", "days");
        Duration.pushHumanSegment(segments, this.fields.hours, "hour", "hours");
        Duration.pushHumanSegment(segments, this.fields.minutes, "minute", "minutes");
        Duration.pushHumanSegment(segments, this.fields.seconds, "second", "seconds");
        Duration.pushHumanSegment(segments, this.fields.milliseconds, "millisecond", "milliseconds");

        return segments.join(" ");
    }

    public toJSON(): string
    {
        return this.toIso();
    }

    public toString(): string
    {
        return this.toIso();
    }

    private totalFixedLengthMilliseconds(): number
    {
        return this.fields.weeks * MILLISECONDS_PER_WEEK
            + this.fields.days * MILLISECONDS_PER_DAY
            + this.fields.hours * MILLISECONDS_PER_HOUR
            + this.fields.minutes * MILLISECONDS_PER_MINUTE
            + this.fields.seconds * MILLISECONDS_PER_SECOND
            + this.fields.milliseconds;
    }

    private totalApproximateMilliseconds(): number
    {
        return this.fields.years * AVERAGE_DAYS_PER_YEAR * MILLISECONDS_PER_DAY
            + this.fields.months * AVERAGE_DAYS_PER_MONTH * MILLISECONDS_PER_DAY
            + this.totalFixedLengthMilliseconds();
    }

    private static renderDatePortion(fields: Required<DurationFields>): string
    {
        let datePortion = "";

        if (fields.years !== 0)
        {
            datePortion += `${fields.years}Y`;
        }

        if (fields.months !== 0)
        {
            datePortion += `${fields.months}M`;
        }

        if (fields.weeks !== 0)
        {
            datePortion += `${fields.weeks}W`;
        }

        if (fields.days !== 0)
        {
            datePortion += `${fields.days}D`;
        }

        return datePortion;
    }

    private static renderTimePortion(fields: Required<DurationFields>): string
    {
        let timePortion = "";

        if (fields.hours !== 0)
        {
            timePortion += `${fields.hours}H`;
        }

        if (fields.minutes !== 0)
        {
            timePortion += `${fields.minutes}M`;
        }

        const secondsWithMilliseconds = Duration.combineSecondsAndMilliseconds(fields.seconds, fields.milliseconds);

        if (secondsWithMilliseconds !== "")
        {
            timePortion += `${secondsWithMilliseconds}S`;
        }

        return timePortion;
    }

    /**
     * Combines integer seconds and fractional milliseconds into the
     * ISO 8601 seconds component (e.g. `1.500` for 1 second 500 ms).
     * Returns `""` when both are zero so the caller can drop the `S`
     * designator entirely.
     */
    private static combineSecondsAndMilliseconds(seconds: number, milliseconds: number): string
    {
        if (seconds === 0 && milliseconds === 0)
        {
            return "";
        }

        if (milliseconds === 0)
        {
            return seconds.toString();
        }

        const totalSeconds = seconds + milliseconds / MILLISECONDS_PER_SECOND;
        return totalSeconds.toString();
    }

    private static pushHumanSegment(
        segments: string[],
        value: number,
        singular: string,
        plural: string
    ): void
    {
        if (value === 0)
        {
            return;
        }

        const noun = Math.abs(value) === 1 ? singular : plural;
        segments.push(`${value} ${noun}`);
    }
}
