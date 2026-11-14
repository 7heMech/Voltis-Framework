import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { resolveDefaultZone } from "@voltis/modules/DateTime/Internal/DefaultZoneResolver";
import { resolveDefaultLocale, resolveWeekStart } from "@voltis/modules/DateTime/Internal/DefaultsResolver";
import { HumanRelativeFormatter } from "@voltis/modules/DateTime/Internal/HumanRelativeFormatter";
import { IsoParser } from "@voltis/modules/DateTime/Internal/IsoParser";
import { LuxonAdapter } from "@voltis/modules/DateTime/Internal/LuxonAdapter";
import type { CalendarDateFields } from "@voltis/modules/DateTime/Internal/LuxonAdapter";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import type { DurationFields } from "@voltis/modules/DateTime/Types/DurationFields";
import type { LocalDateHumanRelativeOptions } from "@voltis/modules/DateTime/Types/HumanRelativeOptions";
import type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";
import { Weekday } from "@voltis/modules/DateTime/Types/Weekday";
import type { ZonedDateTimeOptions } from "@voltis/modules/DateTime/Types/ZonedDateTimeOptions";
import { ZonedDateTime } from "@voltis/modules/DateTime/ZonedDateTime";
import { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * The list of `Weekday` values in ISO order (Monday first). Used to
 * map Luxon's 1–7 weekday integer to the framework's string enum
 * without a per-call switch statement.
 */
/**
 * The earliest and latest dates a `LocalDate` holds: the dates, in UTC, of
 * `Instant.EARLIEST` and `Instant.LATEST`, as `year * 10_000 + month * 100
 * + day`, which orders dates as the calendar does, negative years included.
 */
const EARLIEST_DATE_KEY = -271_821 * 10_000 + 4 * 100 + 20;
const LATEST_DATE_KEY = 275_760 * 10_000 + 9 * 100 + 13;

/** The range, as messages name it. */
const RANGE_TEXT = "-271821-04-20 to +275760-09-13";

const WEEKDAY_BY_ISO_INDEX: readonly Weekday[] = [
    Weekday.Monday,
    Weekday.Tuesday,
    Weekday.Wednesday,
    Weekday.Thursday,
    Weekday.Friday,
    Weekday.Saturday,
    Weekday.Sunday,
];

/**
 * A calendar date — year, month, day — with no time component and no
 * time zone. Useful for birthdays, invoice dates, public holidays,
 * and any value where "midnight on day X in zone Y" would be a less
 * faithful representation than "day X".
 *
 * Immutable: every "mutating-looking" method returns a new
 * `LocalDate`. Two `LocalDate`s with the same `(year, month, day)`
 * are equal under {@link equals} and `compareTo` returns `0`.
 */
export class LocalDate
{
    public static readonly displayName: string = "LocalDate";

    /**
     * The earliest date a `LocalDate` holds, `-271821-04-20`: the date of
     * `Instant.EARLIEST`. Building an earlier one throws `RangeError`.
     */
    public static readonly MIN: LocalDate = new LocalDate(-271_821, 4, 20);

    /**
     * The latest date a `LocalDate` holds, `275760-09-13`: the date of
     * `Instant.LATEST`. Building a later one throws `RangeError`.
     */
    public static readonly MAX: LocalDate = new LocalDate(275_760, 9, 13);

    private readonly yearField: number;
    private readonly monthField: number;
    private readonly dayField: number;

    /** Every date is built here, so none lies outside the range. */
    private constructor(year: number, month: number, day: number)
    {
        if (LocalDate.isWithinRange(year, month, day) === false)
        {
            throw new RangeError(
                `A LocalDate must lie within ${RANGE_TEXT}, the dates of the earliest and latest Instant; ` +
                `received ${year}-${month}-${day}.`
            );
        }

        this.yearField = year;
        this.monthField = month;
        this.dayField = day;
    }

    public static of(year: number, month: number, day: number): LocalDate
    {
        if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day))
        {
            throw new RangeError(`LocalDate.of requires integer year/month/day; received (${year}, ${month}, ${day}).`);
        }

        if (month < 1 || month > 12)
        {
            throw new RangeError(`LocalDate.of: month must be between 1 and 12; received ${month}.`);
        }

        const lastDayOfMonth = IsoParser.daysInMonth(year, month);

        if (day < 1 || day > lastDayOfMonth)
        {
            throw new RangeError(`LocalDate.of: day ${day} does not exist in ${year}-${LocalDate.padNumber(month, 2)}; that month has ${lastDayOfMonth} days.`);
        }

        return new LocalDate(year, month, day);
    }

    public static parse(input: string): LocalDate
    {
        const result = LocalDate.tryParse(input);

        if (result.isError())
        {
            throw result.error;
        }

        return result.value;
    }

    public static tryParse(input: string): Result<LocalDate, InvalidIsoStringError>
    {
        const parsed = IsoParser.parseLocalDate(input);

        if (parsed.isError())
        {
            return Result.error(parsed.error);
        }

        // `IsoParser.parseLocalDate` already calendar-validates, but
        // routing through `LocalDate.of(...)` keeps the contract
        // bulletproof — if the parser ever drops a field-range check,
        // `assertInRange` catches it. Convert any resulting RangeError
        // into the documented Result.error shape.
        try
        {
            return Result.ok(LocalDate.of(parsed.value.year, parsed.value.month, parsed.value.day));
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return Result.error(new InvalidIsoStringError(
                    input,
                    "ISO 8601 local date (YYYY-MM-DD)",
                    error.message
                ));
            }

            throw error;
        }
    }

    /**
     * Returns the calendar date that is currently in effect in the
     * supplied zone, or in the configured default zone when omitted.
     * The default is read from `config('app.timezone')` and throws
     * {@link DefaultZoneMissingError} if unset.
     */
    public static today(zone?: IanaTimeZone): LocalDate
    {
        const effectiveZone = zone ?? resolveDefaultZone();
        const fields = LuxonAdapter.todayInZone(effectiveZone);
        return new LocalDate(fields.year, fields.month, fields.day);
    }

    public get year(): number
    {
        return this.yearField;
    }

    public get month(): number
    {
        return this.monthField;
    }

    public get day(): number
    {
        return this.dayField;
    }

    public get dayOfWeek(): Weekday
    {
        const isoIndex = LuxonAdapter.dayOfWeekForYmd(this.yearField, this.monthField, this.dayField);
        return WEEKDAY_BY_ISO_INDEX[isoIndex - 1];
    }

    public get dayOfYear(): number
    {
        return LuxonAdapter.dayOfYearForYmd(this.yearField, this.monthField, this.dayField);
    }

    public get weekOfYear(): number
    {
        return LuxonAdapter.weekOfYearForYmd(this.yearField, this.monthField, this.dayField);
    }

    public isLeapYear(): boolean
    {
        // Gregorian rule: divisible by 4, except centuries unless divisible by 400.
        if (this.yearField % 4 !== 0)
        {
            return false;
        }

        if (this.yearField % 100 !== 0)
        {
            return true;
        }

        return this.yearField % 400 === 0;
    }

    public isWeekend(): boolean
    {
        const dayOfWeek = this.dayOfWeek;
        return dayOfWeek === Weekday.Saturday || dayOfWeek === Weekday.Sunday;
    }

    /**
     * Combines this date with the supplied time of day to form a
     * `LocalDateTime` (no zone). Use {@link atStartOfDay} or
     * {@link atZone} when a zoned result is required.
     */
    public atTime(time: LocalTime): LocalDateTime
    {
        return LocalDateTime.combine(this, time);
    }

    /**
     * Returns the start of this calendar day in the supplied zone
     * (`00:00:00` local). DST gaps are resolved per
     * `ZonedDateTimeOptions.disambiguation` — defaults to
     * `'compatible'` (first valid time after the gap).
     */
    public atStartOfDay(zone: IanaTimeZone, options?: ZonedDateTimeOptions): ZonedDateTime
    {
        return ZonedDateTime.of(this.yearField, this.monthField, this.dayField, 0, 0, zone, options);
    }

    /**
     * Pairs this date with the supplied time of day and IANA zone to
     * form a `ZonedDateTime`. Equivalent to
     * `this.atTime(time).atZone(zone, options)` once
     * `LocalDateTime.atZone` lands.
     */
    public atZone(time: LocalTime, zone: IanaTimeZone, options?: ZonedDateTimeOptions): ZonedDateTime
    {
        return ZonedDateTime.of(
            this.yearField,
            this.monthField,
            this.dayField,
            time.hour,
            time.minute,
            time.second,
            time.millisecond,
            zone,
            options
        );
    }

    public plusDays(days: number): LocalDate
    {
        const result = LuxonAdapter.addDaysToYmd(this.yearField, this.monthField, this.dayField, days);
        return this.landingOf(result, `plusDays(${days})`);
    }

    public plusMonths(months: number): LocalDate
    {
        const result = LuxonAdapter.addMonthsToYmd(this.yearField, this.monthField, this.dayField, months);
        return this.landingOf(result, `plusMonths(${months})`);
    }

    public plusYears(years: number): LocalDate
    {
        const result = LuxonAdapter.addYearsToYmd(this.yearField, this.monthField, this.dayField, years);
        return this.landingOf(result, `plusYears(${years})`);
    }

    public plusWeeks(weeks: number): LocalDate
    {
        return this.plusDays(weeks * 7);
    }

    /**
     * Adds a date-only duration to this calendar date. Time units
     * (hours, minutes, seconds, milliseconds) are rejected — applying
     * "1 hour" to a calendar date has no meaning. Convert to a
     * `LocalDateTime` or `ZonedDateTime` first for time arithmetic.
     */
    public plus(durationOrFields: Duration | DurationFields): LocalDate
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        if (LocalDate.hasNonDateUnits(duration))
        {
            throw new RangeError(
                "LocalDate.plus only accepts date-level units (years, months, weeks, days). " +
                "Convert to a LocalDateTime or ZonedDateTime for time arithmetic."
            );
        }

        let result: LocalDate = this;

        if (duration.years !== 0)
        {
            result = result.plusYears(duration.years);
        }

        if (duration.months !== 0)
        {
            result = result.plusMonths(duration.months);
        }

        if (duration.weeks !== 0)
        {
            result = result.plusDays(duration.weeks * 7);
        }

        if (duration.days !== 0)
        {
            result = result.plusDays(duration.days);
        }

        return result;
    }

    public minus(durationOrFields: Duration | DurationFields): LocalDate
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        return this.plus(duration.negated());
    }

    public startOfMonth(): LocalDate
    {
        return new LocalDate(this.yearField, this.monthField, 1);
    }

    public endOfMonth(): LocalDate
    {
        const lastDay = IsoParser.daysInMonth(this.yearField, this.monthField);
        return new LocalDate(this.yearField, this.monthField, lastDay);
    }

    public startOfYear(): LocalDate
    {
        return new LocalDate(this.yearField, 1, 1);
    }

    public endOfYear(): LocalDate
    {
        return new LocalDate(this.yearField, 12, 31);
    }

    /**
     * Returns the start of the calendar week containing this date,
     * relative to the supplied `weekStart` (or `config('datetime.weekStart')`
     * if omitted — typically `'monday'` per ISO 8601, but applications can
     * override to `'sunday'` for US-style calendars). The result is always
     * a `LocalDate` carrying the chosen first-day-of-week and never moves
     * the date forward.
     */
    public startOfWeek(options?: { weekStart?: Weekday }): LocalDate
    {
        const weekStart = options?.weekStart ?? resolveWeekStart();
        const isoIndexFromMonday = LuxonAdapter.dayOfWeekForYmd(this.yearField, this.monthField, this.dayField) - 1;
        const weekStartIsoIndex = WEEKDAY_BY_ISO_INDEX.indexOf(weekStart);
        const stepsBackward = (isoIndexFromMonday - weekStartIsoIndex + 7) % 7;

        return this.plusDays(-stepsBackward);
    }

    public endOfWeek(options?: { weekStart?: Weekday }): LocalDate
    {
        return this.startOfWeek(options).plusDays(6);
    }

    public equals(other: LocalDate): boolean
    {
        return this.yearField === other.yearField
            && this.monthField === other.monthField
            && this.dayField === other.dayField;
    }

    public isBefore(other: LocalDate): boolean
    {
        return this.compareTo(other) < 0;
    }

    public isAfter(other: LocalDate): boolean
    {
        return this.compareTo(other) > 0;
    }

    public compareTo(other: LocalDate): -1 | 0 | 1
    {
        if (this.yearField !== other.yearField)
        {
            return this.yearField < other.yearField ? -1 : 1;
        }

        if (this.monthField !== other.monthField)
        {
            return this.monthField < other.monthField ? -1 : 1;
        }

        if (this.dayField !== other.dayField)
        {
            return this.dayField < other.dayField ? -1 : 1;
        }

        return 0;
    }

    /**
     * Tests whether this date falls within the closed or half-open
     * interval `[low, high]`. The `inclusive` option controls whether
     * the upper bound is included — defaults to `true`. The lower
     * bound is always inclusive.
     */
    public isBetween(low: LocalDate, high: LocalDate, options?: { inclusive?: boolean }): boolean
    {
        const inclusive = options?.inclusive ?? true;
        const aboveLow = !this.isBefore(low);

        if (inclusive)
        {
            return aboveLow && !this.isAfter(high);
        }

        return aboveLow && this.isBefore(high);
    }

    public static compare(left: LocalDate, right: LocalDate): -1 | 0 | 1
    {
        return left.compareTo(right);
    }

    public static min(...dates: readonly LocalDate[]): LocalDate
    {
        if (dates.length === 0)
        {
            throw new RangeError("LocalDate.min requires at least one date.");
        }

        let minimum = dates[0];

        for (let index = 1; index < dates.length; index += 1)
        {
            if (dates[index].isBefore(minimum))
            {
                minimum = dates[index];
            }
        }

        return minimum;
    }

    public static max(...dates: readonly LocalDate[]): LocalDate
    {
        if (dates.length === 0)
        {
            throw new RangeError("LocalDate.max requires at least one date.");
        }

        let maximum = dates[0];

        for (let index = 1; index < dates.length; index += 1)
        {
            if (dates[index].isAfter(maximum))
            {
                maximum = dates[index];
            }
        }

        return maximum;
    }

    public toIso(): string
    {
        return `${LocalDate.padYear(this.yearField)}-${LocalDate.padNumber(this.monthField, 2)}-${LocalDate.padNumber(this.dayField, 2)}`;
    }

    /**
     * Formats this date using a Voltis format token string. The
     * locale option only affects locale-aware tokens (e.g. `EEEE`
     * weekday name) — the framework defers full i18n until a future
     * release.
     */
    public format(token: string, options?: { locale?: string }): string
    {
        return LuxonAdapter.formatCalendarDateTime(
            { year: this.yearField, month: this.monthField, day: this.dayField },
            token,
            options?.locale ?? resolveDefaultLocale()
        );
    }

    public toJSON(): string
    {
        return this.toIso();
    }

    public toString(): string
    {
        return this.toIso();
    }

    /**
     * Human-readable relative phrasing of this calendar date compared
     * to `Clock.today()` (or `options.reference` if supplied).
     *
     * The three closest day buckets use calendar-relative phrasing —
     * `"today"`, `"yesterday"`, `"tomorrow"` — which reads more
     * naturally for a date than `"just now"` / `"a day ago"` / `"in
     * a day"` would. Distances of two days or more fall back to the
     * standard distance-based vocabulary (`"3 days ago"`,
     * `"4 weeks ago"`, etc.), matching `Instant.toHumanRelative`.
     *
     * Examples (long style, default):
     *
     *  - same day              → `"today"`
     *  - yesterday             → `"yesterday"`
     *  - tomorrow              → `"tomorrow"`
     *  - 3 days in future      → `"in 3 days"`
     *  - 30 days ago           → `"4 weeks ago"`
     *  - 400 days ago          → `"a year ago"`
     *
     * The `capUnit` option excludes sub-day units at the type level —
     * the `LocalDate` variant only accepts `"days" | "weeks" | "months" | "years"`.
     */
    public toHumanRelative(options: LocalDateHumanRelativeOptions = {}): string
    {
        const reference = options.reference ?? Clock.today();
        const selfUtcEpochMilliseconds = LuxonAdapter.assembleUtcEpochMilliseconds(
            this.yearField,
            this.monthField,
            this.dayField,
            0,
            0,
            0,
            0
        );
        const referenceUtcEpochMilliseconds = LuxonAdapter.assembleUtcEpochMilliseconds(
            reference.year,
            reference.month,
            reference.day,
            0,
            0,
            0,
            0
        );
        const millisecondsPerDay = 86_400_000;
        const diffDays = Math.round((selfUtcEpochMilliseconds - referenceUtcEpochMilliseconds) / millisecondsPerDay);

        return HumanRelativeFormatter.fromDays(diffDays, options);
    }

    private static hasNonDateUnits(duration: Duration): boolean
    {
        return duration.hours !== 0
            || duration.minutes !== 0
            || duration.seconds !== 0
            || duration.milliseconds !== 0;
    }

    /**
     * Whether the fields name a date within the range. Luxon answers
     * arithmetic that left the range of a JavaScript date with `NaN`
     * fields, whose key compares false with both ends, so names none.
     */
    private static isWithinRange(year: number, month: number, day: number): boolean
    {
        const dateKey = year * 10_000 + month * 100 + day;

        return dateKey >= EARLIEST_DATE_KEY && dateKey <= LATEST_DATE_KEY;
    }

    /**
     * The date arithmetic landed on, refused, naming the arithmetic, when
     * it lies outside the range.
     */
    private landingOf(result: CalendarDateFields, operation: string): LocalDate
    {
        if (LocalDate.isWithinRange(result.year, result.month, result.day) === false)
        {
            throw new RangeError(
                `LocalDate.${operation} from ${this.toIso()} lands outside the range a LocalDate holds, ${RANGE_TEXT}.`
            );
        }

        return new LocalDate(result.year, result.month, result.day);
    }

    private static padNumber(value: number, width: number): string
    {
        return value.toString().padStart(width, "0");
    }

    /**
     * Renders the year with at least four digits, preserving any
     * leading sign for the extended-year notation. Years 1-9999
     * always use the unsigned four-digit form to round-trip exactly
     * with the strict ISO regex.
     */
    private static padYear(year: number): string
    {
        if (year < 0)
        {
            return `-${Math.abs(year).toString().padStart(4, "0")}`;
        }

        return year.toString().padStart(4, "0");
    }
}
