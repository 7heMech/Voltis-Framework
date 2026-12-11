import { Duration } from "#voltis/modules/DateTime/Duration";
import { InvalidIsoStringError } from "#voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { InvalidZoneError } from "#voltis/modules/DateTime/Errors/InvalidZoneError";
import { resolveDefaultZone } from "#voltis/modules/DateTime/Internal/DefaultZoneResolver";
import { resolveDefaultLocale, resolveIsoPrecision } from "#voltis/modules/DateTime/Internal/DefaultsResolver";
import { IsoParser } from "#voltis/modules/DateTime/Internal/IsoParser";
import { LuxonAdapter } from "#voltis/modules/DateTime/Internal/LuxonAdapter";
import type { ResolvedZonedDateTime } from "#voltis/modules/DateTime/Internal/LuxonAdapter";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import type { DisambiguationPolicy } from "#voltis/modules/DateTime/Types/DisambiguationPolicy";
import type { DurationFields } from "#voltis/modules/DateTime/Types/DurationFields";
import type { HumanRelativeOptions } from "#voltis/modules/DateTime/Types/HumanRelativeOptions";
import type { IanaTimeZone } from "#voltis/modules/DateTime/Types/IanaTimeZone";
import type { IsoPrecision } from "#voltis/modules/DateTime/Types/IsoPrecision";
import type { ZonedDateTimeOptions } from "#voltis/modules/DateTime/Types/ZonedDateTimeOptions";
import { Result } from "#voltis/modules/Utilities/Result/Result";

const SECONDS_PER_MINUTE = 60;
const MILLISECONDS_PER_MINUTE = 60_000;

/**
 * A `(instant, zone)` pair — the same global moment as an `Instant`,
 * carried alongside the IANA zone used to read its calendar fields.
 *
 * Construction from wall-clock fields takes a `disambiguation` option
 * to control behaviour on DST overlaps (the same wall time exists
 * twice) and gaps (the wall time doesn't exist). The default is
 * `'compatible'` — earlier instance on overlap, first valid time
 * after a gap — matching TC39 Temporal and Java `java.time`.
 *
 * Equality and `compareTo` operate on the **underlying instant**, so
 * `2024-...01:00Z[Etc/UTC]` equals `2024-...02:00+01:00[Europe/London]`.
 * Use {@link equalsZoned} when zone identity matters.
 *
 * Immutable: every "mutating-looking" method returns a new
 * `ZonedDateTime`. The wall-clock fields are resolved once at
 * construction and stored, so accessor reads are pure with no
 * per-call Luxon round-trip.
 */
export class ZonedDateTime
{
    public static readonly displayName: string = "ZonedDateTime";

    private readonly resolved: ResolvedZonedDateTime;

    private constructor(resolved: ResolvedZonedDateTime)
    {
        this.resolved = resolved;
    }

    // Overload signatures — minute / second / millisecond precision,
    // with or without a trailing options object.
    public static of(year: number, month: number, day: number, hour: number, minute: number, zone: IanaTimeZone, options?: ZonedDateTimeOptions): ZonedDateTime;
    public static of(year: number, month: number, day: number, hour: number, minute: number, second: number, zone: IanaTimeZone, options?: ZonedDateTimeOptions): ZonedDateTime;
    public static of(year: number, month: number, day: number, hour: number, minute: number, second: number, millisecond: number, zone: IanaTimeZone, options?: ZonedDateTimeOptions): ZonedDateTime;
    public static of(
        year: number,
        month: number,
        day: number,
        hour: number,
        minute: number,
        ...trailing: ReadonlyArray<unknown>
    ): ZonedDateTime
    {
        const { second, millisecond, zone, options } = ZonedDateTime.unpackTrailingArguments(trailing);
        const disambiguation: DisambiguationPolicy = options?.disambiguation ?? "compatible";

        const resolved = LuxonAdapter.resolveZonedWallClock(
            {
                year: year,
                month: month,
                day: day,
                hour: hour,
                minute: minute,
                second: second,
                millisecond: millisecond,
            },
            zone,
            disambiguation
        );

        return new ZonedDateTime(resolved);
    }

    public static now(zone?: IanaTimeZone): ZonedDateTime
    {
        return ZonedDateTime.fromInstant(Instant.now(), zone ?? resolveDefaultZone());
    }

    public static fromInstant(instant: Instant, zone: IanaTimeZone): ZonedDateTime
    {
        return new ZonedDateTime(LuxonAdapter.zonedFieldsFromInstant(instant.toEpochMilliseconds(), zone));
    }

    /**
     * Parses an ISO 8601 zoned datetime. Accepts both the
     * offset-only form (`2024-05-09T12:00:00+01:00`) and the TC39
     * Temporal extended form with a zone suffix
     * (`2024-05-09T12:00:00+01:00[Europe/London]`).
     *
     * When no zone suffix is present, the resulting `ZonedDateTime`
     * carries `zone = 'UTC'` and the original offset is honoured to
     * compute the underlying instant. Userland that needs the
     * original IANA zone preserved must supply the bracket form
     * (or use `Instant.fromIso` for genuinely zone-less moments).
     */
    public static fromIso(input: string): ZonedDateTime
    {
        const result = ZonedDateTime.tryFromIso(input);

        if (result.isError())
        {
            throw result.error;
        }

        return result.value;
    }

    public static tryFromIso(input: string): Result<ZonedDateTime, InvalidIsoStringError>
    {
        const parsed = IsoParser.parseZonedDateTime(input);

        if (parsed.isError())
        {
            return Result.error(parsed.error);
        }

        const fields = parsed.value;

        // The ISO regex validates zone-bracket *shape*
        // (`[A-Za-z][A-Za-z0-9_+\-./]*`), not IANA membership — a
        // syntactically valid suffix like `[Not/Real]` reaches Luxon
        // and throws `InvalidZoneError` from the underlying zone
        // check. The time-field range is also not validated by the
        // parser. Both failure modes must surface as `Result.error`
        // rather than uncaught throws — otherwise the validator
        // field's `coerceInput` / `parseStringBound` crash the
        // request handler instead of producing a normal rejection.
        try
        {
            LocalTime.of(fields.hour, fields.minute, fields.second, fields.millisecond);
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return Result.error(new InvalidIsoStringError(
                    input,
                    "ISO 8601 zoned datetime",
                    error.message
                ));
            }

            throw error;
        }

        const instant = ZonedDateTime.computeInstantFromOffsetFields(fields);
        const zone = fields.zone ?? "UTC";

        try
        {
            return Result.ok(ZonedDateTime.fromInstant(instant, zone as IanaTimeZone));
        }
        catch (error)
        {
            if (error instanceof InvalidZoneError)
            {
                return Result.error(new InvalidIsoStringError(
                    input,
                    "ISO 8601 zoned datetime",
                    `Bracket zone suffix ${JSON.stringify(zone)} is not a recognised IANA zone.`,
                    { cause: error }
                ));
            }

            throw error;
        }
    }

    public get instant(): Instant
    {
        return Instant.fromEpochMilliseconds(this.resolved.epochMilliseconds);
    }

    public get zone(): IanaTimeZone
    {
        return this.resolved.zone as IanaTimeZone;
    }

    /**
     * The zone's offset from UTC at this instant, expressed as a
     * `Duration`. Positive durations indicate a zone east of UTC
     * (e.g. `Europe/London` in summer returns `PT1H`); negative for
     * zones west of UTC.
     */
    public get offset(): Duration
    {
        return Duration.of({ minutes: this.resolved.offsetMinutes });
    }

    public get year(): number
    {
        return this.resolved.year;
    }

    public get month(): number
    {
        return this.resolved.month;
    }

    public get day(): number
    {
        return this.resolved.day;
    }

    public get hour(): number
    {
        return this.resolved.hour;
    }

    public get minute(): number
    {
        return this.resolved.minute;
    }

    public get second(): number
    {
        return this.resolved.second;
    }

    public get millisecond(): number
    {
        return this.resolved.millisecond;
    }

    public get date(): LocalDate
    {
        return LocalDate.of(this.resolved.year, this.resolved.month, this.resolved.day);
    }

    public get time(): LocalTime
    {
        return LocalTime.of(this.resolved.hour, this.resolved.minute, this.resolved.second, this.resolved.millisecond);
    }

    public get localDateTime(): LocalDateTime
    {
        return LocalDateTime.combine(this.date, this.time);
    }

    /**
     * Returns the same global moment viewed through a different IANA
     * zone. The underlying `Instant` is preserved; only the wall-
     * clock fields and offset change.
     */
    public withZone(newZone: IanaTimeZone): ZonedDateTime
    {
        return ZonedDateTime.fromInstant(this.instant, newZone);
    }

    public toInstant(): Instant
    {
        return this.instant;
    }

    public toLocalDateTime(): LocalDateTime
    {
        return this.localDateTime;
    }

    public toDate(): Date
    {
        return this.instant.toDate();
    }

    /**
     * Adds the supplied duration. Calendar units (years, months,
     * weeks, days) walk the calendar in this zone — adding "1 day"
     * across a DST transition returns a `ZonedDateTime` that is
     * 23 or 25 wall-clock hours later but the calendar day is
     * incremented by one as expected. Time units (hours, minutes,
     * seconds, milliseconds) are added to the underlying instant
     * directly.
     */
    public plus(durationOrFields: Duration | DurationFields): ZonedDateTime
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        let intermediate: ZonedDateTime = this;

        if (duration.years !== 0 || duration.months !== 0 || duration.weeks !== 0 || duration.days !== 0)
        {
            // Walk the calendar in this zone, then re-resolve. Wall-
            // clock fields are the source of truth; the underlying
            // instant moves to whatever the new wall fields map to in
            // this zone.
            const dateAfterCalendarShift = intermediate.date
                .plusYears(duration.years)
                .plusMonths(duration.months)
                .plusWeeks(duration.weeks)
                .plusDays(duration.days);

            intermediate = ZonedDateTime.of(
                dateAfterCalendarShift.year,
                dateAfterCalendarShift.month,
                dateAfterCalendarShift.day,
                intermediate.hour,
                intermediate.minute,
                intermediate.second,
                intermediate.millisecond,
                intermediate.zone
            );
        }

        if (duration.hours !== 0 || duration.minutes !== 0 || duration.seconds !== 0 || duration.milliseconds !== 0)
        {
            const fixedLengthDuration = Duration.of({
                hours: duration.hours,
                minutes: duration.minutes,
                seconds: duration.seconds,
                milliseconds: duration.milliseconds,
            });

            const shiftedInstant = intermediate.instant.plus(fixedLengthDuration);
            intermediate = ZonedDateTime.fromInstant(shiftedInstant, intermediate.zone);
        }

        return intermediate;
    }

    public minus(durationOrFields: Duration | DurationFields): ZonedDateTime
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        return this.plus(duration.negated());
    }

    /**
     * Equality by the underlying instant — two `ZonedDateTime`s
     * representing the same global moment are equal even if their
     * zones differ. Use {@link equalsZoned} when zone identity
     * matters.
     */
    public equals(other: ZonedDateTime): boolean
    {
        return this.resolved.epochMilliseconds === other.resolved.epochMilliseconds;
    }

    /**
     * Strict equality by both the underlying instant and the zone
     * name. Useful when zone-aware persistence needs to distinguish
     * the same moment captured against different zones.
     */
    public equalsZoned(other: ZonedDateTime): boolean
    {
        return this.equals(other) && this.resolved.zone === other.resolved.zone;
    }

    public isBefore(other: ZonedDateTime): boolean
    {
        return this.resolved.epochMilliseconds < other.resolved.epochMilliseconds;
    }

    public isAfter(other: ZonedDateTime): boolean
    {
        return this.resolved.epochMilliseconds > other.resolved.epochMilliseconds;
    }

    public compareTo(other: ZonedDateTime): -1 | 0 | 1
    {
        if (this.resolved.epochMilliseconds < other.resolved.epochMilliseconds)
        {
            return -1;
        }

        if (this.resolved.epochMilliseconds > other.resolved.epochMilliseconds)
        {
            return 1;
        }

        return 0;
    }

    public static compare(left: ZonedDateTime, right: ZonedDateTime): -1 | 0 | 1
    {
        return left.compareTo(right);
    }

    /**
     * Type-guarding assertion that the supplied string names a known
     * IANA time zone. Throws {@link InvalidZoneError} otherwise.
     *
     * Designed for boot-time validation of zone strings sourced from
     * config or env vars — call once on the resolved value, and the
     * compiler narrows it to `IanaTimeZone` for the rest of the
     * scope. Wrapping the throw in a module-specific error at the
     * call site (`config.app.timezone`, `logging.timestampZone`, etc.)
     * keeps the diagnostic message anchored to the caller's domain.
     *
     * ```ts
     * const raw = config.get<string>("logging.timestampZone") ?? "UTC";
     * ZonedDateTime.assertValidZone(raw);          // throws if bogus
     * formatter.setTimestampZone(raw);             // raw is IanaTimeZone here
     * ```
     */
    public static assertValidZone(zone: string): asserts zone is IanaTimeZone
    {
        LuxonAdapter.assertZoneIsKnown(zone);
    }

    public isDaylightSaving(): boolean
    {
        return LuxonAdapter.isInDaylightSaving(this.resolved.epochMilliseconds, this.resolved.zone);
    }

    /**
     * Returns the {@link Instant} of the most recent offset change in
     * this zone *strictly before* this datetime — typically a DST
     * boundary, but also any one-off political offset change (e.g.
     * Russia abolishing DST in 2014). Returns `null` when no
     * transition is found within the framework's bounded search
     * horizon (currently 5 years).
     *
     * "Strictly before" means: if this datetime is exactly at a
     * transition instant, the result is the transition before it,
     * not this one.
     */
    public previousTransition(): Instant | null
    {
        const epochMilliseconds = LuxonAdapter.findPreviousTransition(this.resolved.epochMilliseconds, this.resolved.zone);

        if (epochMilliseconds === null)
        {
            return null;
        }

        return Instant.fromEpochMilliseconds(epochMilliseconds);
    }

    /**
     * Human-readable relative phrasing of this zoned datetime
     * compared to `Clock.now()` (or `options.reference` if supplied).
     * Delegates to {@link Instant.toHumanRelative} — the answer is a
     * function of the underlying global instant, not the zone, so two
     * `ZonedDateTime`s representing the same moment in different
     * zones produce identical relative phrasing.
     *
     * See {@link HumanRelativeOptions} for `style`, `capUnit`, and
     * `justNowThresholdSeconds` settings.
     */
    public toHumanRelative(options: HumanRelativeOptions = {}): string
    {
        return this.instant.toHumanRelative(options);
    }

    /**
     * Returns the {@link Instant} of the next offset change in this
     * zone *strictly after* this datetime — typically a DST boundary,
     * but also any one-off political offset change. Returns `null`
     * when no transition is found within the framework's bounded
     * search horizon (currently 5 years).
     */
    public nextTransition(): Instant | null
    {
        const epochMilliseconds = LuxonAdapter.findNextTransition(this.resolved.epochMilliseconds, this.resolved.zone);

        if (epochMilliseconds === null)
        {
            return null;
        }

        return Instant.fromEpochMilliseconds(epochMilliseconds);
    }

    /**
     * ISO 8601 with offset (`2024-05-09T12:00:00+01:00`). Omits the
     * Temporal `[Zone]` suffix — use {@link toIsoExtended} for the
     * round-trippable form.
     */
    public toIso(options?: { precision?: IsoPrecision }): string
    {
        const precision = options?.precision ?? resolveIsoPrecision();
        const wallTime = ZonedDateTime.renderWallClockPortion(this.resolved, precision);
        const offsetSuffix = ZonedDateTime.renderOffsetSuffix(this.resolved.offsetMinutes);

        return `${wallTime}${offsetSuffix}`;
    }

    /**
     * TC39 Temporal canonical form (`2024-05-09T12:00:00+01:00[Europe/London]`).
     * Round-trips through {@link fromIso} preserving both the instant
     * and the original zone identity.
     */
    public toIsoExtended(options?: { precision?: IsoPrecision }): string
    {
        return `${this.toIso(options)}[${this.resolved.zone}]`;
    }

    public format(token: string, options?: { locale?: string }): string
    {
        return LuxonAdapter.formatCalendarDateTime(
            {
                year: this.resolved.year,
                month: this.resolved.month,
                day: this.resolved.day,
                hour: this.resolved.hour,
                minute: this.resolved.minute,
                second: this.resolved.second,
                millisecond: this.resolved.millisecond,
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
        return this.toIsoExtended();
    }

    /**
     * Unpacks the variable trailing arguments of {@link of} into a
     * concrete `(second, millisecond, zone, options)` tuple. The
     * trailing list is one of:
     *
     *  - `[zone]`                                  → second=0, ms=0, no options
     *  - `[zone, options]`                         → second=0, ms=0, options
     *  - `[second, zone]`                          → ms=0, no options
     *  - `[second, zone, options]`                 → ms=0, options
     *  - `[second, millisecond, zone]`             → no options
     *  - `[second, millisecond, zone, options]`    → full
     */
    private static unpackTrailingArguments(trailing: ReadonlyArray<unknown>): {
        readonly second: number;
        readonly millisecond: number;
        readonly zone: string;
        readonly options: ZonedDateTimeOptions | undefined;
    }
    {
        // Drop a trailing `undefined` so callers that forward an
        // optional `options` parameter as a positional argument
        // (`atStartOfDay`, `LocalDateTime.atZone`, etc.) don't trip
        // the positional-count guard when their caller omitted the
        // option. JavaScript spreads `undefined` like any other
        // value, which would otherwise leave a phantom positional in
        // the trailing list.
        const trimmedTrailing = trailing.length > 0 && trailing[trailing.length - 1] === undefined
            ? trailing.slice(0, -1)
            : trailing;

        const lastArgument = trimmedTrailing[trimmedTrailing.length - 1];
        const optionsAtEnd = ZonedDateTime.isOptionsObject(lastArgument) ? lastArgument as ZonedDateTimeOptions : undefined;
        const positional = optionsAtEnd === undefined ? trimmedTrailing : trimmedTrailing.slice(0, -1);

        if (positional.length === 0 || positional.length > 3)
        {
            throw new RangeError(`ZonedDateTime.of received an unexpected argument shape (positional count: ${positional.length}).`);
        }

        const zone = positional[positional.length - 1];

        if (typeof zone !== "string")
        {
            throw new RangeError("ZonedDateTime.of requires an IANA zone string in the trailing position before any options object.");
        }

        const numericPositional = positional.slice(0, -1);

        for (const candidate of numericPositional)
        {
            if (typeof candidate !== "number" || !Number.isInteger(candidate))
            {
                throw new RangeError("ZonedDateTime.of: second and millisecond must be integers.");
            }
        }

        const second = numericPositional.length >= 1 ? numericPositional[0] as number : 0;
        const millisecond = numericPositional.length >= 2 ? numericPositional[1] as number : 0;

        return {
            second: second,
            millisecond: millisecond,
            zone: zone,
            options: optionsAtEnd,
        };
    }

    private static isOptionsObject(candidate: unknown): boolean
    {
        return typeof candidate === "object" && candidate !== null && !Array.isArray(candidate);
    }

    private static computeInstantFromOffsetFields(fields: {
        year: number;
        month: number;
        day: number;
        hour: number;
        minute: number;
        second: number;
        millisecond: number;
        offsetMinutes: number;
    }): Instant
    {
        const utcMilliseconds = LuxonAdapter.assembleUtcEpochMilliseconds(
            fields.year,
            fields.month,
            fields.day,
            fields.hour,
            fields.minute,
            fields.second,
            fields.millisecond
        );
        const offsetMilliseconds = fields.offsetMinutes * MILLISECONDS_PER_MINUTE;

        return Instant.fromEpochMilliseconds(utcMilliseconds - offsetMilliseconds);
    }

    private static renderWallClockPortion(resolved: ResolvedZonedDateTime, precision: IsoPrecision): string
    {
        const padYear = (year: number): string => year < 0
            ? `-${Math.abs(year).toString().padStart(4, "0")}`
            : year.toString().padStart(4, "0");

        const pad = (value: number, width: number): string => value.toString().padStart(width, "0");

        const date = `${padYear(resolved.year)}-${pad(resolved.month, 2)}-${pad(resolved.day, 2)}`;
        const baseTime = `${pad(resolved.hour, 2)}:${pad(resolved.minute, 2)}:${pad(resolved.second, 2)}`;

        if (precision === "seconds")
        {
            return `${date}T${baseTime}`;
        }

        return `${date}T${baseTime}.${pad(resolved.millisecond, 3)}`;
    }

    private static renderOffsetSuffix(offsetMinutes: number): string
    {
        if (offsetMinutes === 0)
        {
            return "Z";
        }

        const sign = offsetMinutes < 0 ? "-" : "+";
        const absMinutes = Math.abs(offsetMinutes);
        const hours = Math.floor(absMinutes / SECONDS_PER_MINUTE);
        const minutes = absMinutes - hours * SECONDS_PER_MINUTE;

        return `${sign}${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
    }
}
