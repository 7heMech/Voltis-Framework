import { InvalidIsoStringError } from "#voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { InvalidDurationError } from "#voltis/modules/DateTime/Errors/InvalidDurationError";
import { IsoPatterns } from "#voltis/modules/DateTime/Internal/IsoPatterns";
import { Result } from "#voltis/modules/Utilities/Result/Result";

/**
 * Parses strict ISO 8601 forms into the typed `Parsed*` shapes
 * consumed by the public DateTime types. Every pattern lives on
 * `IsoPatterns` — this class owns the parse + field-extraction logic
 * only, with no embedded regex grammar.
 *
 * This module is `Luxon`-free — every check is pure RegExp + string
 * handling. The DateTime types call `LuxonAdapter` only after these
 * patterns have already confirmed the input shape, so Luxon never sees
 * an input it could plausibly mis-parse.
 */

export type ParsedLocalDate = {
    readonly year: number;
    readonly month: number;
    readonly day: number;
};

export type ParsedLocalTime = {
    readonly hour: number;
    readonly minute: number;
    readonly second: number;
    readonly millisecond: number;
};

export type ParsedLocalDateTime = ParsedLocalDate & ParsedLocalTime;

export type ParsedInstant = ParsedLocalDateTime & {
    /** Offset in minutes east of UTC. `Z` yields `0`. */
    readonly offsetMinutes: number;
};

export type ParsedZonedDateTime = ParsedInstant & {
    /** The IANA zone name captured from the `[Zone]` suffix, or `null`
     *  when the bracket form was omitted. */
    readonly zone: string | null;
};

export type ParsedDuration = {
    readonly years: number;
    readonly months: number;
    readonly weeks: number;
    readonly days: number;
    readonly hours: number;
    readonly minutes: number;
    readonly seconds: number;
    readonly milliseconds: number;
};

export class IsoParser
{
    public static parseLocalDate(input: string): Result<ParsedLocalDate, InvalidIsoStringError>
    {
        if (!IsoPatterns.localDate.test(input))
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 local date (YYYY-MM-DD)"));
        }

        const [yearText, monthText, dayText] = IsoParser.splitLocalDate(input);
        const year = Number.parseInt(yearText, 10);
        const month = Number.parseInt(monthText, 10);
        const day = Number.parseInt(dayText, 10);

        if (!IsoParser.isValidCalendarDate(year, month, day))
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 local date (YYYY-MM-DD)", `Calendar date ${year}-${month}-${day} does not exist.`));
        }

        return Result.ok({ year: year, month: month, day: day });
    }

    public static parseLocalTime(input: string): Result<ParsedLocalTime, InvalidIsoStringError>
    {
        if (!IsoPatterns.localTime.test(input))
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 local time (HH:MM:SS[.SSS])"));
        }

        return Result.ok(IsoParser.extractTimeFields(input));
    }

    public static parseLocalDateTime(input: string): Result<ParsedLocalDateTime, InvalidIsoStringError>
    {
        if (!IsoPatterns.localDateTime.test(input))
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 local datetime (YYYY-MM-DDTHH:MM:SS[.SSS])"));
        }

        const tIndex = input.indexOf("T");
        const datePortion = input.slice(0, tIndex);
        const timePortion = input.slice(tIndex + 1);

        const dateResult = IsoParser.parseLocalDate(datePortion);

        if (dateResult.isError())
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 local datetime (YYYY-MM-DDTHH:MM:SS[.SSS])", `Date portion: ${dateResult.error.message}`));
        }

        const timeFields = IsoParser.extractTimeFields(timePortion);

        return Result.ok({ ...dateResult.value, ...timeFields });
    }

    public static parseInstant(input: string): Result<ParsedInstant, InvalidIsoStringError>
    {
        if (!IsoPatterns.instant.test(input))
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 instant with offset (YYYY-MM-DDTHH:MM:SS[.SSS]Z|±HH:MM)"));
        }

        const offsetSplit = IsoParser.splitOffsetFromInstant(input);
        const localDateTimeResult = IsoParser.parseLocalDateTime(offsetSplit.localDateTimePortion);

        if (localDateTimeResult.isError())
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 instant with offset (YYYY-MM-DDTHH:MM:SS[.SSS]Z|±HH:MM)", localDateTimeResult.error.message));
        }

        return Result.ok({ ...localDateTimeResult.value, offsetMinutes: offsetSplit.offsetMinutes });
    }

    public static parseZonedDateTime(input: string): Result<ParsedZonedDateTime, InvalidIsoStringError>
    {
        const match = IsoPatterns.zonedDateTime.exec(input);

        if (match === null)
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 zoned datetime (YYYY-MM-DDTHH:MM:SS[.SSS]Z|±HH:MM optionally followed by [IANA/Zone])"));
        }

        const zoneSuffix = match[1] ?? null;
        const offsetPortion = zoneSuffix === null ? input : input.slice(0, input.lastIndexOf("["));

        const instantResult = IsoParser.parseInstant(offsetPortion);

        if (instantResult.isError())
        {
            return Result.error(new InvalidIsoStringError(input, "ISO 8601 zoned datetime", instantResult.error.message));
        }

        return Result.ok({ ...instantResult.value, zone: zoneSuffix });
    }

    public static parseDuration(input: string): Result<ParsedDuration, InvalidDurationError>
    {
        const match = IsoPatterns.duration.exec(input);

        if (match === null)
        {
            return Result.error(new InvalidDurationError(input));
        }

        // Named groups — the regex's W-alone branch populates only
        // `sign` + `weeks`; the multi-component branch populates the
        // rest. Either way every absent designator produces `undefined`
        // which `parseDurationComponent` maps to `0`.
        const groups = match.groups ?? {};
        const sign = groups.sign === "-" ? -1 : 1;
        const years = IsoParser.parseDurationComponent(groups.years) * sign;
        const months = IsoParser.parseDurationComponent(groups.months) * sign;
        const weeks = IsoParser.parseDurationComponent(groups.weeks) * sign;
        const days = IsoParser.parseDurationComponent(groups.days) * sign;
        const hours = IsoParser.parseDurationComponent(groups.hours) * sign;
        const minutes = IsoParser.parseDurationComponent(groups.minutes) * sign;
        const seconds = IsoParser.parseDurationComponent(groups.seconds) * sign;

        // ISO 8601 allows fractional smallest components — we surface
        // any sub-second portion of the seconds field as milliseconds
        // so the consumer can store an integer-only DurationFields.
        const secondsInteger = Math.trunc(seconds);
        const milliseconds = Math.round((seconds - secondsInteger) * 1000);

        return Result.ok({
            years: years,
            months: months,
            weeks: weeks,
            days: days,
            hours: hours,
            minutes: minutes,
            seconds: secondsInteger,
            milliseconds: milliseconds,
        });
    }

    public static matchesLocalDatePattern(input: string): boolean
    {
        return IsoPatterns.localDate.test(input);
    }

    public static matchesLocalTimePattern(input: string): boolean
    {
        return IsoPatterns.localTime.test(input);
    }

    public static matchesLocalDateTimePattern(input: string): boolean
    {
        return IsoPatterns.localDateTime.test(input);
    }

    public static matchesInstantPattern(input: string): boolean
    {
        return IsoPatterns.instant.test(input);
    }

    public static matchesZonedDateTimePattern(input: string): boolean
    {
        return IsoPatterns.zonedDateTime.test(input);
    }

    public static matchesDurationPattern(input: string): boolean
    {
        return IsoPatterns.duration.test(input);
    }

    private static splitLocalDate(input: string): [string, string, string]
    {
        // The extended-year leading sign (if any) is part of the year
        // token. We split on the final two `-` separators so a negative
        // year doesn't get peeled off incorrectly.
        const lastHyphen = input.lastIndexOf("-");
        const dayText = input.slice(lastHyphen + 1);
        const yearMonthPortion = input.slice(0, lastHyphen);
        const monthHyphen = yearMonthPortion.lastIndexOf("-");
        const monthText = yearMonthPortion.slice(monthHyphen + 1);
        const yearText = yearMonthPortion.slice(0, monthHyphen);

        return [yearText, monthText, dayText];
    }

    private static extractTimeFields(timeText: string): ParsedLocalTime
    {
        const [hourMinuteSecond, fractionPortion] = timeText.split(".") as [string, string | undefined];
        const [hourText, minuteText, secondText] = hourMinuteSecond.split(":");

        const hour = Number.parseInt(hourText, 10);
        const minute = Number.parseInt(minuteText, 10);
        const second = Number.parseInt(secondText, 10);
        const millisecond = IsoParser.fractionToMilliseconds(fractionPortion);

        return { hour: hour, minute: minute, second: second, millisecond: millisecond };
    }

    private static splitOffsetFromInstant(input: string): { localDateTimePortion: string; offsetMinutes: number }
    {
        if (input.endsWith("Z"))
        {
            return { localDateTimePortion: input.slice(0, -1), offsetMinutes: 0 };
        }

        // Walk back from the end to locate the offset sign. The offset
        // is always exactly six characters: `±HH:MM`.
        const offsetSignIndex = input.length - 6;
        const offsetPortion = input.slice(offsetSignIndex);
        const localDateTimePortion = input.slice(0, offsetSignIndex);

        const sign = offsetPortion.charAt(0) === "-" ? -1 : 1;
        const offsetHours = Number.parseInt(offsetPortion.slice(1, 3), 10);
        const offsetMinutes = Number.parseInt(offsetPortion.slice(4, 6), 10);

        return {
            localDateTimePortion: localDateTimePortion,
            offsetMinutes: sign * (offsetHours * 60 + offsetMinutes),
        };
    }

    private static fractionToMilliseconds(fractionPortion: string | undefined): number
    {
        if (fractionPortion === undefined)
        {
            return 0;
        }

        // Pad / truncate to exactly three digits so callers get a
        // millisecond-precision integer regardless of the input width.
        const millisecondsText = fractionPortion.length >= 3
            ? fractionPortion.slice(0, 3)
            : fractionPortion.padEnd(3, "0");

        return Number.parseInt(millisecondsText, 10);
    }

    private static parseDurationComponent(textOrUndefined: string | undefined): number
    {
        if (textOrUndefined === undefined)
        {
            return 0;
        }

        return Number.parseFloat(textOrUndefined);
    }

    private static isValidCalendarDate(year: number, month: number, day: number): boolean
    {
        if (month < 1 || month > 12)
        {
            return false;
        }

        if (day < 1 || day > IsoParser.daysInMonth(year, month))
        {
            return false;
        }

        return true;
    }

    /**
     * The days in a month of the proleptic Gregorian calendar, counted
     * rather than read off a Luxon date. `LocalDate` counts with it too,
     * since no Luxon date can be built for the first of April in the year
     * -271821, though later days of that month are dates a `LocalDate`
     * holds.
     */
    public static daysInMonth(year: number, month: number): number
    {
        if (month === 2)
        {
            return IsoParser.isLeapYear(year) ? 29 : 28;
        }

        if (month === 4 || month === 6 || month === 9 || month === 11)
        {
            return 30;
        }

        return 31;
    }

    private static isLeapYear(year: number): boolean
    {
        if (year % 4 !== 0)
        {
            return false;
        }

        if (year % 100 !== 0)
        {
            return true;
        }

        return year % 400 === 0;
    }
}
