import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { InvalidHttpDateError } from "@voltis/modules/DateTime/Errors/InvalidHttpDateError";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { UnsupportedDurationUnitError } from "@voltis/modules/DateTime/Errors/UnsupportedDurationUnitError";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { HttpDateFormatter } from "@voltis/modules/DateTime/Internal/HttpDateFormatter";
import { HttpDateParser } from "@voltis/modules/DateTime/Internal/HttpDateParser";
import { HumanRelativeFormatter } from "@voltis/modules/DateTime/Internal/HumanRelativeFormatter";
import { IsoParser } from "@voltis/modules/DateTime/Internal/IsoParser";
import { LuxonAdapter } from "@voltis/modules/DateTime/Internal/LuxonAdapter";
import { resolveIsoPrecision } from "@voltis/modules/DateTime/Internal/DefaultsResolver";
import type { DurationFields } from "@voltis/modules/DateTime/Types/DurationFields";
import type { HumanRelativeOptions } from "@voltis/modules/DateTime/Types/HumanRelativeOptions";
import type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";
import type { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { ZonedDateTime } from "@voltis/modules/DateTime/ZonedDateTime";
import { Result } from "@voltis/modules/Utilities/Result/Result";

const MILLISECONDS_PER_SECOND = 1_000;

/**
 * The furthest from the Unix epoch an `Instant` reaches, in milliseconds
 * either way: the range of a JavaScript date, which the formatting and
 * the native `Date` interop rest on.
 */
const EPOCH_MILLISECONDS_LIMIT = 8_640_000_000_000_000;

/**
 * A point on the global UTC timeline, stored as integer milliseconds
 * since the Unix epoch.
 *
 * `Instant` deliberately has no calendar fields (no year, no month,
 * no hour) — those concepts require a time zone to mean anything,
 * and an instant has none. Convert to `ZonedDateTime` via
 * `atZone(zone)` to read calendar components.
 *
 * Immutable: every "mutating-looking" method returns a new `Instant`.
 * Equality and ordering are by underlying epoch millisecond.
 *
 * An `Instant` lies between {@link EARLIEST} (`-271821-04-20T00:00:00Z`)
 * and {@link LATEST} (`+275760-09-13T00:00:00Z`), the range of a
 * JavaScript date. Building one outside it, from epoch milliseconds or
 * seconds, or with `plus()` or `minus()`, throws `RangeError`, and
 * `tryFromIso()` answers `InvalidIsoStringError`, so no `Instant` can hold
 * a time it could not write as ISO 8601 or hand to a `Date`.
 */
export class Instant
{
    public static readonly displayName: string = "Instant";

    /** The Unix epoch: `1970-01-01T00:00:00Z`. */
    public static readonly EPOCH: Instant = new Instant(0);

    /** The earliest instant: `-271821-04-20T00:00:00Z`. */
    public static readonly EARLIEST: Instant = new Instant(-EPOCH_MILLISECONDS_LIMIT);

    /** The latest instant: `+275760-09-13T00:00:00Z`. */
    public static readonly LATEST: Instant = new Instant(EPOCH_MILLISECONDS_LIMIT);

    private readonly epochMilliseconds: number;

    /** Every instant is built here, so none lies outside the range. */
    private constructor(epochMilliseconds: number)
    {
        if (Instant.isWithinRange(epochMilliseconds) === false)
        {
            throw new RangeError(
                `An Instant must lie between ${-EPOCH_MILLISECONDS_LIMIT} and ${EPOCH_MILLISECONDS_LIMIT} epoch ` +
                "milliseconds (-271821-04-20T00:00:00Z to +275760-09-13T00:00:00Z), the range of a JavaScript " +
                `date; received ${epochMilliseconds}.`
            );
        }

        this.epochMilliseconds = epochMilliseconds;
    }

    public static now(): Instant
    {
        return new Instant(LuxonAdapter.currentEpochMillis());
    }

    public static fromEpochMilliseconds(epochMilliseconds: number): Instant
    {
        Instant.assertFiniteEpoch(epochMilliseconds, "epoch milliseconds");
        return new Instant(epochMilliseconds);
    }

    public static fromEpochSeconds(epochSeconds: number): Instant
    {
        Instant.assertFiniteEpoch(epochSeconds, "epoch seconds");
        return new Instant(epochSeconds * MILLISECONDS_PER_SECOND);
    }

    /**
     * Parses a strict ISO 8601 instant — `yyyy-MM-ddTHH:mm:ss[.SSS]`
     * with a `Z` suffix or `±HH:MM` offset. Throws
     * {@link InvalidIsoStringError} on parse failure. Use
     * {@link tryFromIso} when failure is part of the API surface.
     */
    public static fromIso(input: string): Instant
    {
        const result = Instant.tryFromIso(input);

        if (result.isError())
        {
            throw result.error;
        }

        return result.value;
    }

    public static tryFromIso(input: string): Result<Instant, InvalidIsoStringError>
    {
        const parsed = IsoParser.parseInstant(input);

        if (parsed.isError())
        {
            return Result.error(parsed.error);
        }

        const fields = parsed.value;

        // `IsoParser.parseInstant` validates the date portion via
        // `parseLocalDate` (calendar-aware) but does NOT range-check
        // the time fields. `Date.UTC` would silently *normalise* an
        // out-of-range value (e.g. `hour=25` becomes the next day at
        // 01:00), producing a wrong-but-plausible epoch — a Result
        // contract leak via corruption rather than a thrown error.
        // Route the time fields through `LocalTime.of(...)` first so
        // `assertInRange` either accepts them or throws `RangeError`,
        // then convert that throw to the documented Result.error.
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
                    "ISO 8601 instant with offset (YYYY-MM-DDTHH:MM:SS[.SSS]Z|±HH:MM)",
                    error.message
                ));
            }

            throw error;
        }

        // `LuxonAdapter.assembleUtcEpochMilliseconds` wraps
        // `Date.UTC(...)` so the native API stays adapter-internal.
        // The captured offset is then subtracted in milliseconds to
        // give the true UTC instant: a positive offset (e.g.
        // `+01:00`) means the local clock is ahead of UTC, so the
        // underlying instant is *earlier* than the wall-clock value.
        const utcMilliseconds = LuxonAdapter.assembleUtcEpochMilliseconds(
            fields.year,
            fields.month,
            fields.day,
            fields.hour,
            fields.minute,
            fields.second,
            fields.millisecond
        );
        const offsetMilliseconds = fields.offsetMinutes * 60 * MILLISECONDS_PER_SECOND;
        const epochMilliseconds = utcMilliseconds - offsetMilliseconds;

        // Past the range, the date arithmetic answers NaN, or a time no
        // Instant holds once the offset is taken off.
        if (Instant.isWithinRange(epochMilliseconds) === false)
        {
            return Result.error(new InvalidIsoStringError(
                input,
                "ISO 8601 instant with offset (YYYY-MM-DDTHH:MM:SS[.SSS]Z|±HH:MM)",
                "It lies outside the range an Instant holds, -271821-04-20T00:00:00Z to +275760-09-13T00:00:00Z."
            ));
        }

        return Result.ok(new Instant(epochMilliseconds));
    }

    /**
     * Parses an RFC 7231 §7.1.1.1 HTTP-date header value. Accepts all
     * three wire formats — `IMF-fixdate`, `RFC 850`, and `asctime` —
     * for backwards compatibility with very old origin servers, and
     * applies strict calendar/clock validation so malformed inputs
     * surface as `InvalidHttpDateError` rather than silently rolling
     * to a different instant.
     *
     * Use this when the caller knows the input came from a trusted
     * source (an outbound response Date header echoed back, a
     * fixture, a test). Use {@link tryFromHttpDate} for headers
     * received from a peer — failure is part of the API surface
     * there.
     */
    public static fromHttpDate(input: string): Instant
    {
        return HttpDateParser.parse(input);
    }

    /**
     * Result-returning variant of {@link fromHttpDate}. Returns
     * `Result.error(InvalidHttpDateError)` on parse failure so HTTP
     * middleware reading caller-supplied `Date` / `Last-Modified` /
     * `If-Modified-Since` / `If-Unmodified-Since` headers can branch
     * to a 400 Bad Request without an unhandled throw escaping into
     * the framework's default 500 path.
     */
    public static tryFromHttpDate(input: string): Result<Instant, InvalidHttpDateError>
    {
        return HttpDateParser.tryParse(input);
    }

    /**
     * Escape hatch for interop with code that still uses native
     * `Date`. The wrapped value's `.getTime()` becomes the returned
     * instant's epoch milliseconds; an `Invalid Date` input throws
     * `RangeError` because there is no sensible instant it could
     * stand for.
     */
    public static fromDate(date: Date): Instant
    {
        const epochMilliseconds = date.getTime();
        Instant.assertFiniteEpoch(epochMilliseconds, "Date.getTime()");
        return new Instant(epochMilliseconds);
    }

    public toEpochMilliseconds(): number
    {
        return this.epochMilliseconds;
    }

    public toEpochSeconds(): number
    {
        return this.epochMilliseconds / MILLISECONDS_PER_SECOND;
    }

    /**
     * Returns a native `Date` carrying the same instant. This is an
     * escape hatch for legacy interop only — userland code should
     * stay on the immutable types. The returned `Date` is a fresh
     * instance; mutating it does not affect this `Instant`.
     */
    public toDate(): Date
    {
        return LuxonAdapter.newDateFromEpochMilliseconds(this.epochMilliseconds);
    }

    /**
     * Returns a `ZonedDateTime` carrying the same global moment as
     * this `Instant`, viewed through the supplied IANA zone.
     */
    public atZone(zone: IanaTimeZone): ZonedDateTime
    {
        return ZonedDateTime.fromInstant(this, zone);
    }

    /**
     * Returns a new instant offset by the supplied duration. The
     * duration must be calendar-free (no years, no months) — an
     * `Instant` has no calendar context, so "add one month" has no
     * defined meaning. Convert to a `ZonedDateTime` first
     * (`instant.atZone(zone)`) for calendar arithmetic.
     */
    public plus(durationOrFields: Duration | DurationFields): Instant
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        if (duration.hasCalendarUnits())
        {
            throw new UnsupportedDurationUnitError("Instant.plus");
        }

        return new Instant(this.epochMilliseconds + duration.toMilliseconds());
    }

    public minus(durationOrFields: Duration | DurationFields): Instant
    {
        const duration = durationOrFields instanceof Duration
            ? durationOrFields
            : Duration.of(durationOrFields);

        return this.plus(duration.negated());
    }

    public equals(other: Instant): boolean
    {
        return this.epochMilliseconds === other.epochMilliseconds;
    }

    public isBefore(other: Instant): boolean
    {
        return this.epochMilliseconds < other.epochMilliseconds;
    }

    public isAfter(other: Instant): boolean
    {
        return this.epochMilliseconds > other.epochMilliseconds;
    }

    public compareTo(other: Instant): -1 | 0 | 1
    {
        if (this.epochMilliseconds < other.epochMilliseconds)
        {
            return -1;
        }

        if (this.epochMilliseconds > other.epochMilliseconds)
        {
            return 1;
        }

        return 0;
    }

    /**
     * Returns the difference `other - this` as a `Duration`. The
     * result is the elapsed wall-clock time and never carries
     * calendar units. A negative result indicates `other` is before
     * this instant.
     */
    public diff(other: Instant): Duration
    {
        return Duration.ofMilliseconds(other.epochMilliseconds - this.epochMilliseconds);
    }

    /**
     * Returns the elapsed `Duration` since the supplied earlier
     * instant. Mirrors `Instant.diff` with the arguments flipped so
     * call sites read in time order: `now.since(then)` rather than
     * `then.diff(now)`.
     */
    public since(earlier: Instant): Duration
    {
        return Duration.ofMilliseconds(this.epochMilliseconds - earlier.epochMilliseconds);
    }

    public static compare(left: Instant, right: Instant): -1 | 0 | 1
    {
        return left.compareTo(right);
    }

    public static min(...instants: readonly Instant[]): Instant
    {
        if (instants.length === 0)
        {
            throw new RangeError("Instant.min requires at least one instant.");
        }

        let minimum = instants[0];

        for (let index = 1; index < instants.length; index += 1)
        {
            const candidate = instants[index];

            if (candidate.isBefore(minimum))
            {
                minimum = candidate;
            }
        }

        return minimum;
    }

    public static max(...instants: readonly Instant[]): Instant
    {
        if (instants.length === 0)
        {
            throw new RangeError("Instant.max requires at least one instant.");
        }

        let maximum = instants[0];

        for (let index = 1; index < instants.length; index += 1)
        {
            const candidate = instants[index];

            if (candidate.isAfter(maximum))
            {
                maximum = candidate;
            }
        }

        return maximum;
    }

    /**
     * ISO 8601 representation in UTC (suffixed with `Z`). Without an
     * explicit `precision` option the result uses the precision
     * configured via `config('datetime.iso.precision')`.
     */
    public toIso(options?: { precision?: IsoPrecision }): string
    {
        const precision = options?.precision ?? resolveIsoPrecision();
        return LuxonAdapter.formatInstantIso(this.epochMilliseconds, precision);
    }

    /**
     * RFC 7231 §7.1.1.1 IMF-fixdate representation in GMT/UTC, e.g.
     * `Sun, 06 Nov 1994 08:49:37 GMT`. The wire format truncates to
     * second precision (no fractional seconds) by definition; round-
     * tripping an instant with sub-second precision through this
     * method loses the milliseconds.
     *
     * The framework only ever emits IMF-fixdate per RFC 7231
     * §7.1.1.2 ("A sender that generates HTTP-date values MUST
     * generate them in the IMF-fixdate format") — the legacy RFC 850
     * and asctime formats are accepted on the parse side but never
     * produced. Use this when setting the `Date`, `Last-Modified`,
     * `Expires`, or `If-Modified-Since` headers on outbound traffic.
     */
    public toHttpDate(): string
    {
        return HttpDateFormatter.formatImfFixdate(this.epochMilliseconds);
    }

    /**
     * Human-readable relative phrasing of this instant compared to
     * `Clock.now()` (or `options.reference` if supplied).
     *
     * Produces English-only output by design — i18n is deferred per
     * the DateTime plan. Default thresholds and styles match the
     * common "5 minutes ago" / "in 3 hours" vocabulary; see
     * {@link HumanRelativeOptions} for `style`, `capUnit`, and
     * `justNowThresholdSeconds` settings.
     *
     * Examples (long style, default):
     *
     *  - 3 seconds ago        → `"just now"`
     *  - 30 seconds ago       → `"30 seconds ago"`
     *  - 1 minute ago         → `"a minute ago"`
     *  - 90 minutes in future → `"in an hour"`
     *  - 3 days in future     → `"in 3 days"`
     *  - 30 days ago          → `"4 weeks ago"`
     *  - 400 days ago         → `"a year ago"`
     *
     * Use `{ reference }` in tests so the output is deterministic
     * even without `Clock.freeze(...)`.
     */
    public toHumanRelative(options: HumanRelativeOptions = {}): string
    {
        const reference = options.reference ?? Clock.now();
        const diffMilliseconds = this.epochMilliseconds - reference.toEpochMilliseconds();

        return HumanRelativeFormatter.fromMilliseconds(diffMilliseconds, options);
    }

    public toJSON(): string
    {
        return this.toIso();
    }

    public toString(): string
    {
        return this.toIso();
    }

    /** Whether `epochMilliseconds` is a number an Instant can hold. */
    private static isWithinRange(epochMilliseconds: number): boolean
    {
        return Math.abs(epochMilliseconds) <= EPOCH_MILLISECONDS_LIMIT;
    }

    private static assertFiniteEpoch(value: number, label: string): void
    {
        if (!Number.isFinite(value))
        {
            throw new RangeError(`${label} must be a finite number; received ${value}.`);
        }
    }
}
