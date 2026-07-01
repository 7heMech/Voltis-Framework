import { Duration } from "@voltis/modules/DateTime/Duration";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { IsoParser } from "@voltis/modules/DateTime/Internal/IsoParser";
import { LuxonAdapter } from "@voltis/modules/DateTime/Internal/LuxonAdapter";
import type { DurationFields } from "@voltis/modules/DateTime/Types/DurationFields";
import type { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { resolveDefaultLocale, resolveIsoPrecision } from "@voltis/modules/DateTime/Internal/DefaultsResolver";
import { Result } from "@voltis/modules/Utilities/Result/Result";

const MILLISECONDS_PER_SECOND = 1_000;
const MILLISECONDS_PER_MINUTE = 60 * MILLISECONDS_PER_SECOND;
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE;
const MILLISECONDS_PER_DAY = 24 * MILLISECONDS_PER_HOUR;

/**
 * The result of arithmetic that may overflow past midnight: the new
 * time-of-day plus an integer count of days carried forward (or back,
 * if negative). Callers that have a date context (e.g.
 * `LocalDateTime`) use the `daysCarried` field to keep the date in
 * sync.
 */
export type LocalTimeAdditionResult = {
    readonly time: LocalTime;
    readonly daysCarried: number;
};

/**
 * Time of day — hour, minute, second, millisecond — with no date and
 * no time zone. Useful for opening hours (`'09:00'`), recurring
 * times of day, and any value that has no associated calendar
 * context.
 *
 * Immutable: every "mutating-looking" method returns a new
 * `LocalTime`. Arithmetic operations that would overflow past
 * midnight (or under-flow before it) return a {@link LocalTimeAdditionResult}
 * carrying the `daysCarried` count so callers with date context can
 * roll the date accordingly.
 */
export class LocalTime
{
    public static readonly displayName: string = "LocalTime";

    /** `00:00:00.000`. */
    public static readonly MIDNIGHT: LocalTime = new LocalTime(0, 0, 0, 0);

    /** `12:00:00.000`. */
    public static readonly NOON: LocalTime = new LocalTime(12, 0, 0, 0);

    /** `00:00:00.000` — same as {@link MIDNIGHT}, included for parity with `LocalDate.MIN`. */
    public static readonly MIN: LocalTime = LocalTime.MIDNIGHT;

    /** `23:59:59.999` — the latest time the millisecond storage can express on a 24-hour clock. */
    public static readonly MAX: LocalTime = new LocalTime(23, 59, 59, 999);

    private readonly hourField: number;
    private readonly minuteField: number;
    private readonly secondField: number;
    private readonly millisecondField: number;

    private constructor(hour: number, minute: number, second: number, millisecond: number)
    {
        this.hourField = hour;
        this.minuteField = minute;
        this.secondField = second;
        this.millisecondField = millisecond;
    }

    public static of(hour: number, minute: number, second: number = 0, millisecond: number = 0): LocalTime
    {
        LocalTime.assertInRange("hour", hour, 0, 23);
        LocalTime.assertInRange("minute", minute, 0, 59);
        LocalTime.assertInRange("second", second, 0, 59);
        LocalTime.assertInRange("millisecond", millisecond, 0, 999);

        return new LocalTime(hour, minute, second, millisecond);
    }

    public static parse(input: string): LocalTime
    {
        const result = LocalTime.tryParse(input);

        if (result.isError())
        {
            throw result.error;
        }

        return result.value;
    }

    public static tryParse(input: string): Result<LocalTime, InvalidIsoStringError>
    {
        const parsed = IsoParser.parseLocalTime(input);

        if (parsed.isError())
        {
            return Result.error(parsed.error);
        }

        // `IsoParser.parseLocalTime` validates only the regex shape
        // (`\d{2}:\d{2}:\d{2}[.\d{3}]?`), not field values — `25:61:99`
        // matches the shape but is semantically invalid. Route through
        // `LocalTime.of(...)` so `assertInRange` runs, and surface any
        // resulting RangeError as a parse failure rather than a thrown
        // exception (this is the `try*` variant — failure is part of
        // the contract).
        try
        {
            return Result.ok(LocalTime.of(parsed.value.hour, parsed.value.minute, parsed.value.second, parsed.value.millisecond));
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return Result.error(new InvalidIsoStringError(
                    input,
                    "ISO 8601 local time (HH:MM:SS[.SSS])",
                    error.message
                ));
            }

            throw error;
        }
    }

    public get hour(): number
    {
        return this.hourField;
    }

    public get minute(): number
    {
        return this.minuteField;
    }

    public get second(): number
    {
        return this.secondField;
    }

    public get millisecond(): number
    {
        return this.millisecondField;
    }

    public plusHours(hours: number): LocalTimeAdditionResult
    {
        return this.plusMilliseconds(hours * MILLISECONDS_PER_HOUR);
    }

    public plusMinutes(minutes: number): LocalTimeAdditionResult
    {
        return this.plusMilliseconds(minutes * MILLISECONDS_PER_MINUTE);
    }

    public plusSeconds(seconds: number): LocalTimeAdditionResult
    {
        return this.plusMilliseconds(seconds * MILLISECONDS_PER_SECOND);
    }

    public plusMilliseconds(milliseconds: number): LocalTimeAdditionResult
    {
        const totalMilliseconds = this.toMillisecondOfDay() + milliseconds;
        const daysCarried = Math.floor(totalMilliseconds / MILLISECONDS_PER_DAY);
        const remainingMilliseconds = ((totalMilliseconds % MILLISECONDS_PER_DAY) + MILLISECONDS_PER_DAY) % MILLISECONDS_PER_DAY;

        return {
            time: LocalTime.fromMillisecondOfDay(remainingMilliseconds),
            daysCarried: daysCarried,
        };
    }

    /**
     * Adds a fixed-length time duration to this time-of-day. Calendar
     * units (years, months) and date-only units (weeks, days) are
     * rejected — applying them to a bare time-of-day has no meaning.
     * Convert to a `LocalDateTime` or `ZonedDateTime` first when date
     * arithmetic is needed.
     */
    public plus(durationOrFields: Duration | DurationFields): LocalTimeAdditionResult
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        if (duration.hasCalendarUnits() || duration.weeks !== 0 || duration.days !== 0)
        {
            throw new RangeError(
                "LocalTime.plus only accepts hours, minutes, seconds, and milliseconds. " +
                "Calendar and date units require a date context — use LocalDateTime or ZonedDateTime."
            );
        }

        const totalMilliseconds = duration.hours * MILLISECONDS_PER_HOUR
            + duration.minutes * MILLISECONDS_PER_MINUTE
            + duration.seconds * MILLISECONDS_PER_SECOND
            + duration.milliseconds;

        return this.plusMilliseconds(totalMilliseconds);
    }

    public minus(durationOrFields: Duration | DurationFields): LocalTimeAdditionResult
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        return this.plus(duration.negated());
    }

    public equals(other: LocalTime): boolean
    {
        return this.hourField === other.hourField
            && this.minuteField === other.minuteField
            && this.secondField === other.secondField
            && this.millisecondField === other.millisecondField;
    }

    public isBefore(other: LocalTime): boolean
    {
        return this.compareTo(other) < 0;
    }

    public isAfter(other: LocalTime): boolean
    {
        return this.compareTo(other) > 0;
    }

    public compareTo(other: LocalTime): -1 | 0 | 1
    {
        const left = this.toMillisecondOfDay();
        const right = other.toMillisecondOfDay();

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

    public static compare(left: LocalTime, right: LocalTime): -1 | 0 | 1
    {
        return left.compareTo(right);
    }

    /**
     * Returns the number of milliseconds since `00:00:00.000` —
     * always in the half-open range `[0, 86_400_000)`. Useful when
     * computing offsets, table lookups, or interop with code that
     * stores time as a milliseconds-of-day integer.
     */
    public toMillisecondOfDay(): number
    {
        return this.hourField * MILLISECONDS_PER_HOUR
            + this.minuteField * MILLISECONDS_PER_MINUTE
            + this.secondField * MILLISECONDS_PER_SECOND
            + this.millisecondField;
    }

    public toIso(options?: { precision?: IsoPrecision }): string
    {
        const precision = options?.precision ?? resolveIsoPrecision();
        const baseTime = `${LocalTime.padNumber(this.hourField, 2)}:${LocalTime.padNumber(this.minuteField, 2)}:${LocalTime.padNumber(this.secondField, 2)}`;

        if (precision === "seconds")
        {
            return baseTime;
        }

        return `${baseTime}.${LocalTime.padNumber(this.millisecondField, 3)}`;
    }

    public format(token: string, options?: { locale?: string }): string
    {
        return LuxonAdapter.formatCalendarDateTime(
            {
                hour: this.hourField,
                minute: this.minuteField,
                second: this.secondField,
                millisecond: this.millisecondField,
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

    private static fromMillisecondOfDay(millisecondOfDay: number): LocalTime
    {
        const hour = Math.floor(millisecondOfDay / MILLISECONDS_PER_HOUR);
        const afterHours = millisecondOfDay - hour * MILLISECONDS_PER_HOUR;
        const minute = Math.floor(afterHours / MILLISECONDS_PER_MINUTE);
        const afterMinutes = afterHours - minute * MILLISECONDS_PER_MINUTE;
        const second = Math.floor(afterMinutes / MILLISECONDS_PER_SECOND);
        const millisecond = afterMinutes - second * MILLISECONDS_PER_SECOND;

        return new LocalTime(hour, minute, second, millisecond);
    }

    private static assertInRange(label: string, value: number, low: number, high: number): void
    {
        if (!Number.isInteger(value) || value < low || value > high)
        {
            throw new RangeError(`LocalTime.of: ${label} must be an integer between ${low} and ${high}; received ${value}.`);
        }
    }

    private static padNumber(value: number, width: number): string
    {
        return value.toString().padStart(width, "0");
    }
}
