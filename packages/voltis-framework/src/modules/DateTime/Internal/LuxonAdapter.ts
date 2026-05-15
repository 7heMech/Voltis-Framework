import { DateTime } from "luxon";

import { AmbiguousLocalTimeError } from "@voltis/modules/DateTime/Errors/AmbiguousLocalTimeError";
import { FormatInputMismatchError } from "@voltis/modules/DateTime/Errors/FormatInputMismatchError";
import { InvalidZoneError } from "@voltis/modules/DateTime/Errors/InvalidZoneError";
import { SkippedLocalTimeError } from "@voltis/modules/DateTime/Errors/SkippedLocalTimeError";
import { FormatTokens } from "@voltis/modules/DateTime/Internal/FormatTokens";
import type { DisambiguationPolicy } from "@voltis/modules/DateTime/Types/DisambiguationPolicy";
import type { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { Result } from "@voltis/modules/Utilities/Result";

const MILLISECONDS_PER_HOUR = 3_600_000;
const MILLISECONDS_PER_DAY = 24 * MILLISECONDS_PER_HOUR;

/**
 * Maximum distance — in either direction — that `findNextTransition`
 * / `findPreviousTransition` will walk before giving up and returning
 * `null`. Five years comfortably covers any DST-observing zone (which
 * transitions twice yearly) and reaches back past most one-off
 * political offset changes (e.g. Russia abolishing DST in 2014, Samoa
 * crossing the date line in 2011). Callers that need a wider horizon
 * can grow this constant, but the v1 contract is deliberately
 * bounded — unbounded searches are a foot-gun on zones that have
 * genuinely settled (UTC, or any zone permanently on a fixed offset).
 */
const TRANSITION_SEARCH_HORIZON_MILLISECONDS = 5 * 365 * MILLISECONDS_PER_DAY;

export type CalendarDateFields = {
    readonly year: number;
    readonly month: number;
    readonly day: number;
};

export type WallClockTimeFields = {
    readonly hour: number;
    readonly minute: number;
    readonly second: number;
    readonly millisecond: number;
};

export type CalendarDateTimeFields = CalendarDateFields & WallClockTimeFields;

export type ResolvedZonedDateTime = CalendarDateTimeFields & {
    readonly epochMilliseconds: number;
    readonly offsetMinutes: number;
    readonly zone: string;
};

/**
 * The single seam between the DateTime module and Luxon. Every other
 * file in `DateTime/` is Luxon-free; this adapter is the only place
 * `import { DateTime } from "luxon"` is permitted.
 *
 * The adapter is also the only place in the framework allowed to use
 * `Date.now()` or `new Date(...)`. Treating both Luxon and the native
 * `Date` constructor as adapter-internal dependencies keeps every
 * caller — `Instant`, `LocalDate`, `Clock`, the validators — operating
 * on plain numbers, strings, and structured field bags. Nothing
 * Luxon-typed leaks out.
 *
 */
export class LuxonAdapter
{
    /**
     * Returns the current epoch-millis reading from the system clock.
     * Wraps `Date.now()` so framework-wide hermeticism (no `Date.now`
     * outside this adapter) stays intact.
     */
    public static currentEpochMillis(): number
    {
        return Date.now();
    }

    /**
     * Formats an epoch-millis instant as an ISO 8601 string in UTC
     * (suffixed with `Z`), at the requested precision.
     *
     * Centralising the format here means every caller across the
     * module produces byte-identical output for the same input, and
     * a future precision option (e.g. nanos) only needs to be added
     * in one place.
     */
    public static formatInstantIso(epochMillis: number, precision: IsoPrecision): string
    {
        const dateTime = DateTime.fromMillis(epochMillis, { zone: "utc" });

        if (precision === "seconds")
        {
            // `suppressMilliseconds: true` drops the `.SSS` portion;
            // Luxon's `toISO` always renders with offset, which for
            // UTC is the literal `Z`.
            return dateTime.toISO({ suppressMilliseconds: true, includeOffset: true }) ?? "";
        }

        return dateTime.toISO({ suppressMilliseconds: false, includeOffset: true }) ?? "";
    }

    /**
     * Computes the epoch-millis reading for a wall-clock UTC value
     * given as broken-down fields. Wraps `Date.UTC(...)` so the
     * native `Date` API stays adapter-internal — no `new Date(...)`
     * is created here; this is pure arithmetic.
     *
     * The month parameter is 1-based (January = 1) to match the
     * convention used by every other `LocalDate` / `Instant` field
     * in the module. `Date.UTC` is 0-based internally; the
     * conversion happens here.
     */
    public static assembleUtcEpochMilliseconds(
        year: number,
        monthOneBased: number,
        day: number,
        hour: number,
        minute: number,
        second: number,
        millisecond: number
    ): number
    {
        return Date.UTC(year, monthOneBased - 1, day, hour, minute, second, millisecond);
    }

    /**
     * Constructs a native `Date` carrying the supplied epoch instant.
     * The framework only ever calls this on the boundary methods
     * (`Instant.toDate()`, `ZonedDateTime.toDate()`) that exist for
     * legacy interop; nothing inside the DateTime module operates
     * on `Date` objects.
     */
    public static newDateFromEpochMilliseconds(epochMilliseconds: number): Date
    {
        return new Date(epochMilliseconds);
    }

    /**
     * Returns the calendar date that is currently in effect in the
     * supplied IANA zone. Throws {@link InvalidZoneError} if the zone
     * name is unknown.
     */
    public static todayInZone(zone: string): CalendarDateFields
    {
        const luxon = DateTime.now().setZone(zone);
        LuxonAdapter.assertValidLuxon(luxon, zone);
        return { year: luxon.year, month: luxon.month, day: luxon.day };
    }

    public static dayOfWeekForYmd(year: number, month: number, day: number): number
    {
        // Luxon returns 1 (Monday) through 7 (Sunday) per ISO 8601 — the
        // same convention Voltis exposes via the `Weekday` enum.
        return LuxonAdapter.localDateFromYmd(year, month, day).weekday;
    }

    public static dayOfYearForYmd(year: number, month: number, day: number): number
    {
        return LuxonAdapter.localDateFromYmd(year, month, day).ordinal;
    }

    public static weekOfYearForYmd(year: number, month: number, day: number): number
    {
        return LuxonAdapter.localDateFromYmd(year, month, day).weekNumber;
    }

    public static addDaysToYmd(year: number, month: number, day: number, days: number): CalendarDateFields
    {
        const result = LuxonAdapter.localDateFromYmd(year, month, day).plus({ days: days });
        return { year: result.year, month: result.month, day: result.day };
    }

    public static addMonthsToYmd(year: number, month: number, day: number, months: number): CalendarDateFields
    {
        const result = LuxonAdapter.localDateFromYmd(year, month, day).plus({ months: months });
        return { year: result.year, month: result.month, day: result.day };
    }

    public static addYearsToYmd(year: number, month: number, day: number, years: number): CalendarDateFields
    {
        const result = LuxonAdapter.localDateFromYmd(year, month, day).plus({ years: years });
        return { year: result.year, month: result.month, day: result.day };
    }

    public static daysInMonth(year: number, month: number): number
    {
        return LuxonAdapter.localDateFromYmd(year, month, 1).daysInMonth ?? 0;
    }

    /**
     * Formats a local date / time / datetime using a Voltis format
     * token string. The token surface is owned by
     * {@link FormatTokens} — unknown tokens throw
     * {@link InvalidFormatError} before any string reaches Luxon, so
     * the framework's grammar is the contract, not Luxon's. The
     * locale is optional and only affects locale-aware tokens
     * (`EEEE` weekday names, `MMMM` month names, `a` AM/PM, etc.).
     */
    public static formatCalendarDateTime(
        fields: Partial<CalendarDateTimeFields>,
        format: string,
        locale: string | undefined
    ): string
    {
        FormatTokens.validate(format);

        const luxon = DateTime.fromObject(
            {
                year: fields.year ?? 1970,
                month: fields.month ?? 1,
                day: fields.day ?? 1,
                hour: fields.hour ?? 0,
                minute: fields.minute ?? 0,
                second: fields.second ?? 0,
                millisecond: fields.millisecond ?? 0,
            },
            locale !== undefined ? { zone: "utc", locale: locale } : { zone: "utc" }
        );

        return luxon.toFormat(format);
    }

    /**
     * Parses a string against a Voltis format token string. Returns
     * a {@link Result} carrying the parsed calendar + wall-clock
     * fields on success, or a {@link FormatInputMismatchError} when
     * the input does not match the format.
     *
     * The two failure modes are deliberately distinct:
     *  - Format grammar errors (unknown token, unterminated literal)
     *    throw {@link InvalidFormatError} via `FormatTokens.validate`
     *    — they signal a schema author mistake and should fail loudly.
     *  - Input mismatch is a routine validation outcome and surfaces
     *    inside `Result.error` — callers branch on `result.isError()`
     *    instead of catching an exception for normal control flow.
     *
     * The `try` prefix follows the Voltis convention shared with
     * `Instant.tryFromIso`, `LocalDate.tryParse`, etc.: the prefix
     * marks the Result-returning variant; the throwing variant would
     * be `parseWithFormat` without the prefix. Only the `try` shape
     * is offered here because every caller is a validator field that
     * wants graceful failure handling.
     *
     * Missing components in the input become `0` (or `1` for date
     * components, matching Luxon's defaults).
     */
    public static tryParseWithFormat(
        input: string,
        format: string,
        locale: string | undefined
    ): Result<CalendarDateTimeFields, FormatInputMismatchError>
    {
        FormatTokens.validate(format);

        const luxon = DateTime.fromFormat(
            input,
            format,
            locale !== undefined ? { zone: "utc", locale: locale } : { zone: "utc" }
        );

        if (!luxon.isValid)
        {
            return Result.error(new FormatInputMismatchError(input, format, luxon.invalidExplanation));
        }

        return Result.ok({
            year: luxon.year,
            month: luxon.month,
            day: luxon.day,
            hour: luxon.hour,
            minute: luxon.minute,
            second: luxon.second,
            millisecond: luxon.millisecond,
        });
    }

    /**
     * Computes the zoned datetime fields (wall-clock + offset) for a
     * given epoch instant viewed through an IANA zone.
     */
    public static zonedFieldsFromInstant(epochMilliseconds: number, zone: string): ResolvedZonedDateTime
    {
        const luxon = DateTime.fromMillis(epochMilliseconds, { zone: zone });
        LuxonAdapter.assertValidLuxon(luxon, zone);

        return {
            year: luxon.year,
            month: luxon.month,
            day: luxon.day,
            hour: luxon.hour,
            minute: luxon.minute,
            second: luxon.second,
            millisecond: luxon.millisecond,
            epochMilliseconds: luxon.toMillis(),
            offsetMinutes: luxon.offset,
            zone: zone,
        };
    }

    /**
     * Resolves a wall-clock value in an IANA zone to a specific
     * instant, applying the chosen disambiguation policy on DST
     * overlaps and gaps.
     *
     * Algorithm:
     *  1. Construct the requested wall-clock value in the zone.
     *  2. If the result's wall fields match the input AND adding one
     *     hour also yields a result whose wall fields match the input
     *     — we're inside an overlap (the same wall time occurs twice).
     *     Apply the policy: `earlier`/`compatible` → first instance,
     *     `later` → second instance, `reject` → throw.
     *  3. If the result's wall fields don't match the input — we're
     *     inside a gap (the wall time doesn't exist). Apply the
     *     policy: `earlier` → last valid time before the gap (subtract
     *     one hour from Luxon's promoted result), `later`/
     *     `compatible` → first valid time after the gap (Luxon's
     *     default), `reject` → throw.
     *  4. Otherwise the wall time is unambiguous — return as-is.
     */
    public static resolveZonedWallClock(
        fields: CalendarDateTimeFields,
        zone: string,
        disambiguation: DisambiguationPolicy
    ): ResolvedZonedDateTime
    {
        const candidate = DateTime.fromObject(fields, { zone: zone });
        LuxonAdapter.assertValidLuxon(candidate, zone);

        const candidateMatches = LuxonAdapter.wallClockMatches(candidate, fields);

        if (candidateMatches)
        {
            // Either unambiguous or the earlier instance of an
            // overlap. Probe one hour later to discriminate.
            const oneHourLater = DateTime.fromMillis(candidate.toMillis() + MILLISECONDS_PER_HOUR, { zone: zone });

            if (LuxonAdapter.wallClockMatches(oneHourLater, fields))
            {
                // Overlap — both candidate and oneHourLater represent
                // the requested wall time at different offsets.
                if (disambiguation === "reject")
                {
                    throw new AmbiguousLocalTimeError(LuxonAdapter.renderWallClockLocal(fields), zone);
                }

                if (disambiguation === "later")
                {
                    return LuxonAdapter.luxonToResolved(oneHourLater, zone);
                }

                return LuxonAdapter.luxonToResolved(candidate, zone);
            }

            return LuxonAdapter.luxonToResolved(candidate, zone);
        }

        // Gap — Luxon's result represents the first valid time after
        // the gap (its wall fields don't match the input).
        if (disambiguation === "reject")
        {
            throw new SkippedLocalTimeError(LuxonAdapter.renderWallClockLocal(fields), zone);
        }

        if (disambiguation === "earlier")
        {
            const lastValidBeforeGap = DateTime.fromMillis(candidate.toMillis() - MILLISECONDS_PER_HOUR, { zone: zone });
            return LuxonAdapter.luxonToResolved(lastValidBeforeGap, zone);
        }

        return LuxonAdapter.luxonToResolved(candidate, zone);
    }

    /**
     * Validates that a string names a known IANA time zone. Throws
     * {@link InvalidZoneError} otherwise. The check is cheap — Luxon
     * caches the zone resolution internally.
     */
    public static assertZoneIsKnown(zone: string): void
    {
        const probe = DateTime.now().setZone(zone);
        LuxonAdapter.assertValidLuxon(probe, zone);
    }

    /**
     * Returns whether the supplied instant falls inside daylight-
     * saving time in the supplied zone (e.g. BST rather than GMT in
     * `Europe/London`).
     */
    public static isInDaylightSaving(epochMilliseconds: number, zone: string): boolean
    {
        const luxon = DateTime.fromMillis(epochMilliseconds, { zone: zone });
        LuxonAdapter.assertValidLuxon(luxon, zone);
        return luxon.isInDST;
    }

    /**
     * Finds the next instant — strictly after `fromEpochMilliseconds` —
     * at which the supplied IANA zone's offset changes. Returns the
     * transition instant (the first millisecond at which the new offset
     * applies) as epoch milliseconds, or `null` when no transition is
     * found within the framework's search horizon.
     *
     * "Transition" means any offset change — DST start/end *and*
     * one-off political changes (e.g. Russia abolishing DST in 2014).
     * Callers reading this as a "DST" helper should be aware that a
     * zone abandoning DST counts as a transition the first time it
     * happens.
     *
     * Algorithm: walk forward in 1-day steps comparing offsets; when
     * a step crosses an offset change, binary-search within that day
     * for the exact millisecond boundary. Cost is O(days × log₂(day))
     * in the worst case — cheap for the 1–2 transitions per year
     * found in typical zones.
     */
    public static findNextTransition(fromEpochMilliseconds: number, zone: string): number | null
    {
        const maxEpochMilliseconds = fromEpochMilliseconds + TRANSITION_SEARCH_HORIZON_MILLISECONDS;
        let cursorOffset = LuxonAdapter.offsetMinutesAt(fromEpochMilliseconds, zone);
        let cursor = fromEpochMilliseconds;

        while (cursor < maxEpochMilliseconds)
        {
            const nextCursor = Math.min(cursor + MILLISECONDS_PER_DAY, maxEpochMilliseconds);
            const nextOffset = LuxonAdapter.offsetMinutesAt(nextCursor, zone);

            if (nextOffset !== cursorOffset)
            {
                return LuxonAdapter.refineTransitionBoundary(cursor, nextCursor, cursorOffset, zone);
            }

            cursor = nextCursor;
            cursorOffset = nextOffset;
        }

        return null;
    }

    /**
     * Finds the most recent instant — strictly before
     * `fromEpochMilliseconds` — at which the supplied IANA zone's
     * offset changed. Returns the transition instant as epoch
     * milliseconds, or `null` when no transition is found within the
     * framework's search horizon.
     *
     * The starting point is offset by `-1` millisecond so that, if
     * `fromEpochMilliseconds` is *exactly* a transition instant, the
     * result is the transition before it — preserving "strictly
     * before" semantics in line with Joda's `ZoneRules.previousTransition`.
     */
    public static findPreviousTransition(fromEpochMilliseconds: number, zone: string): number | null
    {
        // Step into the "before transition" regime if `fromEpochMilliseconds`
        // is exactly at a transition boundary, so the loop searches for the
        // transition that strictly precedes it.
        const searchStart = fromEpochMilliseconds - 1;
        const minEpochMilliseconds = searchStart - TRANSITION_SEARCH_HORIZON_MILLISECONDS;
        let cursorOffset = LuxonAdapter.offsetMinutesAt(searchStart, zone);
        let cursor = searchStart;

        while (cursor > minEpochMilliseconds)
        {
            const previousCursor = Math.max(cursor - MILLISECONDS_PER_DAY, minEpochMilliseconds);
            const previousOffset = LuxonAdapter.offsetMinutesAt(previousCursor, zone);

            if (previousOffset !== cursorOffset)
            {
                return LuxonAdapter.refineTransitionBoundary(previousCursor, cursor, previousOffset, zone);
            }

            cursor = previousCursor;
            cursorOffset = previousOffset;
        }

        return null;
    }

    /**
     * Returns the zone's offset in minutes at the supplied instant.
     * A thin wrapper around Luxon so the transition-search code reads
     * in terms of offsets rather than Luxon `DateTime` instances.
     */
    private static offsetMinutesAt(epochMilliseconds: number, zone: string): number
    {
        return DateTime.fromMillis(epochMilliseconds, { zone: zone }).offset;
    }

    /**
     * Binary-searches for the exact millisecond at which the zone's
     * offset changes, given a bracket `(low, high]` known to span a
     * single transition. `offsetBeforeTransition` is the offset
     * applying at `low`; the search returns the first millisecond at
     * which a different offset applies. Standard half-open boundary
     * search — terminates in ⌈log₂(high − low)⌉ iterations.
     */
    private static refineTransitionBoundary(
        low: number,
        high: number,
        offsetBeforeTransition: number,
        zone: string
    ): number
    {
        let lowCursor = low;
        let highCursor = high;

        while (highCursor - lowCursor > 1)
        {
            const midCursor = Math.floor((lowCursor + highCursor) / 2);
            const midOffset = LuxonAdapter.offsetMinutesAt(midCursor, zone);

            if (midOffset === offsetBeforeTransition)
            {
                lowCursor = midCursor;
            }
            else
            {
                highCursor = midCursor;
            }
        }

        return highCursor;
    }

    private static localDateFromYmd(year: number, month: number, day: number): DateTime
    {
        const luxon = DateTime.fromObject({ year: year, month: month, day: day }, { zone: "utc" });

        if (!luxon.isValid)
        {
            throw new RangeError(
                `Cannot construct a Luxon DateTime from ${year}-${month}-${day} ` +
                `(reason: ${luxon.invalidExplanation ?? "unknown"}).`
            );
        }

        return luxon;
    }

    private static assertValidLuxon(luxon: DateTime, zone: string): void
    {
        if (!luxon.isValid)
        {
            throw new InvalidZoneError(zone, { cause: luxon.invalidExplanation });
        }
    }

    private static wallClockMatches(luxon: DateTime, fields: CalendarDateTimeFields): boolean
    {
        return luxon.year === fields.year
            && luxon.month === fields.month
            && luxon.day === fields.day
            && luxon.hour === fields.hour
            && luxon.minute === fields.minute
            && luxon.second === fields.second
            && luxon.millisecond === fields.millisecond;
    }

    private static luxonToResolved(luxon: DateTime, zone: string): ResolvedZonedDateTime
    {
        return {
            year: luxon.year,
            month: luxon.month,
            day: luxon.day,
            hour: luxon.hour,
            minute: luxon.minute,
            second: luxon.second,
            millisecond: luxon.millisecond,
            epochMilliseconds: luxon.toMillis(),
            offsetMinutes: luxon.offset,
            zone: zone,
        };
    }

    private static renderWallClockLocal(fields: CalendarDateTimeFields): string
    {
        const pad = (value: number, width: number): string => value.toString().padStart(width, "0");
        const padYear = (year: number): string => year < 0
            ? `-${Math.abs(year).toString().padStart(4, "0")}`
            : year.toString().padStart(4, "0");

        const baseTime = `${pad(fields.hour, 2)}:${pad(fields.minute, 2)}:${pad(fields.second, 2)}`;
        const datePart = `${padYear(fields.year)}-${pad(fields.month, 2)}-${pad(fields.day, 2)}`;

        if (fields.millisecond === 0)
        {
            return `${datePart}T${baseTime}`;
        }

        return `${datePart}T${baseTime}.${pad(fields.millisecond, 3)}`;
    }
}
