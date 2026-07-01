import { Duration } from "@voltis/modules/DateTime/Duration";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { IsoParser } from "@voltis/modules/DateTime/Internal/IsoParser";
import { LuxonAdapter } from "@voltis/modules/DateTime/Internal/LuxonAdapter";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import type { DurationFields } from "@voltis/modules/DateTime/Types/DurationFields";
import type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";
import type { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import type { ZonedDateTimeOptions } from "@voltis/modules/DateTime/Types/ZonedDateTimeOptions";
import { ZonedDateTime } from "@voltis/modules/DateTime/ZonedDateTime";
import { resolveDefaultLocale, resolveIsoPrecision } from "@voltis/modules/DateTime/Internal/DefaultsResolver";
import { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * A wall-clock value combining a calendar date and a time of day,
 * with **no time zone**. The same `LocalDateTime` refers to a
 * different global instant in every zone — interpret it via
 * `atZone(zone)` to fix it to a specific moment.
 *
 * Useful for floating values that should always read as the same
 * wall-clock value regardless of viewer zone (e.g. event start times
 * stored against a separate "event zone" column), or for the
 * intermediate stage of constructing a `ZonedDateTime` from
 * user-supplied form inputs.
 *
 * Immutable — every "mutating-looking" method returns a new
 * `LocalDateTime`.
 */
export class LocalDateTime
{
    public static readonly displayName: string = "LocalDateTime";

    private readonly dateField: LocalDate;
    private readonly timeField: LocalTime;

    private constructor(date: LocalDate, time: LocalTime)
    {
        this.dateField = date;
        this.timeField = time;
    }

    public static of(
        year: number,
        month: number,
        day: number,
        hour: number = 0,
        minute: number = 0,
        second: number = 0,
        millisecond: number = 0
    ): LocalDateTime
    {
        return new LocalDateTime(
            LocalDate.of(year, month, day),
            LocalTime.of(hour, minute, second, millisecond)
        );
    }

    public static combine(date: LocalDate, time: LocalTime): LocalDateTime
    {
        return new LocalDateTime(date, time);
    }

    public static parse(input: string): LocalDateTime
    {
        const result = LocalDateTime.tryParse(input);

        if (result.isError())
        {
            throw result.error;
        }

        return result.value;
    }

    public static tryParse(input: string): Result<LocalDateTime, InvalidIsoStringError>
    {
        const parsed = IsoParser.parseLocalDateTime(input);

        if (parsed.isError())
        {
            return Result.error(parsed.error);
        }

        const fields = parsed.value;

        // `IsoParser.parseLocalDateTime` validates only the regex shape,
        // not field values — `'2024-01-01T25:00:00'` matches but is
        // semantically invalid. `LocalDate.of` / `LocalTime.of` enforce
        // ranges and throw `RangeError`, which would otherwise escape a
        // method declared to return `Result`. Catch and convert.
        try
        {
            return Result.ok(new LocalDateTime(
                LocalDate.of(fields.year, fields.month, fields.day),
                LocalTime.of(fields.hour, fields.minute, fields.second, fields.millisecond)
            ));
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return Result.error(new InvalidIsoStringError(
                    input,
                    "ISO 8601 local datetime (YYYY-MM-DDTHH:MM:SS[.SSS])",
                    error.message
                ));
            }

            throw error;
        }
    }

    public get date(): LocalDate
    {
        return this.dateField;
    }

    public get time(): LocalTime
    {
        return this.timeField;
    }

    public get year(): number
    {
        return this.dateField.year;
    }

    public get month(): number
    {
        return this.dateField.month;
    }

    public get day(): number
    {
        return this.dateField.day;
    }

    public get hour(): number
    {
        return this.timeField.hour;
    }

    public get minute(): number
    {
        return this.timeField.minute;
    }

    public get second(): number
    {
        return this.timeField.second;
    }

    public get millisecond(): number
    {
        return this.timeField.millisecond;
    }

    /**
     * Returns a new `LocalDateTime` shifted by the supplied duration.
     * The time portion is applied first; any midnight overflow is
     * carried into the date portion automatically. Calendar units
     * (years, months) apply to the date, with the same day-clamping
     * semantics as `LocalDate.plusMonths` (e.g. Jan 31 + 1 month →
     * Feb 28/29).
     */
    public plus(durationOrFields: Duration | DurationFields): LocalDateTime
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        const timeAddition = this.timeField.plus(Duration.of({
            hours: duration.hours,
            minutes: duration.minutes,
            seconds: duration.seconds,
            milliseconds: duration.milliseconds,
        }));

        let newDate = this.dateField;

        if (duration.years !== 0)
        {
            newDate = newDate.plusYears(duration.years);
        }

        if (duration.months !== 0)
        {
            newDate = newDate.plusMonths(duration.months);
        }

        if (duration.weeks !== 0)
        {
            newDate = newDate.plusDays(duration.weeks * 7);
        }

        if (duration.days !== 0)
        {
            newDate = newDate.plusDays(duration.days);
        }

        if (timeAddition.daysCarried !== 0)
        {
            newDate = newDate.plusDays(timeAddition.daysCarried);
        }

        return new LocalDateTime(newDate, timeAddition.time);
    }

    public minus(durationOrFields: Duration | DurationFields): LocalDateTime
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        return this.plus(duration.negated());
    }

    /**
     * Resolves this wall-clock value to a specific instant in the
     * supplied zone, applying the disambiguation policy on DST
     * overlaps and gaps. Defaults to `'compatible'`.
     */
    public atZone(zone: IanaTimeZone, options?: ZonedDateTimeOptions): ZonedDateTime
    {
        return ZonedDateTime.of(
            this.year,
            this.month,
            this.day,
            this.hour,
            this.minute,
            this.second,
            this.millisecond,
            zone,
            options
        );
    }

    public equals(other: LocalDateTime): boolean
    {
        return this.dateField.equals(other.dateField) && this.timeField.equals(other.timeField);
    }

    public isBefore(other: LocalDateTime): boolean
    {
        return this.compareTo(other) < 0;
    }

    public isAfter(other: LocalDateTime): boolean
    {
        return this.compareTo(other) > 0;
    }

    public compareTo(other: LocalDateTime): -1 | 0 | 1
    {
        const dateComparison = this.dateField.compareTo(other.dateField);

        if (dateComparison !== 0)
        {
            return dateComparison;
        }

        return this.timeField.compareTo(other.timeField);
    }

    public static compare(left: LocalDateTime, right: LocalDateTime): -1 | 0 | 1
    {
        return left.compareTo(right);
    }

    public toIso(options?: { precision?: IsoPrecision }): string
    {
        const precision = options?.precision ?? resolveIsoPrecision();
        return `${this.dateField.toIso()}T${this.timeField.toIso({ precision: precision })}`;
    }

    public format(token: string, options?: { locale?: string }): string
    {
        return LuxonAdapter.formatCalendarDateTime(
            {
                year: this.year,
                month: this.month,
                day: this.day,
                hour: this.hour,
                minute: this.minute,
                second: this.second,
                millisecond: this.millisecond,
            },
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
}
