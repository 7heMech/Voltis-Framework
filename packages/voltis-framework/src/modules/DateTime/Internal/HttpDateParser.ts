import { InvalidHttpDateError } from "@voltis/modules/DateTime/Errors/InvalidHttpDateError";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { HttpDatePatterns } from "@voltis/modules/DateTime/Internal/HttpDatePatterns";
import { LuxonAdapter } from "@voltis/modules/DateTime/Internal/LuxonAdapter";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * Parser for HTTP `Date`-style header values per RFC 7231 §7.1.1.1.
 *
 * Three historical wire formats are accepted; the framework only ever
 * emits the modern `IMF-fixdate` form, but receivers must accept all
 * three for backwards compatibility with very old HTTP servers.
 *
 *  - `IMF-fixdate`  — `Sun, 06 Nov 1994 08:49:37 GMT`   (modern; RFC 5322)
 *  - `rfc850`       — `Sunday, 06-Nov-94 08:49:37 GMT`  (obsolete; two-digit year)
 *  - `asctime`      — `Sun Nov  6 08:49:37 1994`        (obsolete; from C's `asctime`)
 *
 * All three are in GMT (UTC) by spec, so the resulting {@link Instant}
 * is the UTC moment those wall-clock fields name.
 *
 * Intended primary consumers are the HTTP module's `Date`,
 * `Last-Modified`, and `If-Modified-Since` header handlers
 */
export class HttpDateParser
{
    public static readonly displayName: string = "HttpDateParser";

    private static readonly DAY_NAMES_LONG: Record<string, void> = {
        "monday": undefined,
        "tuesday": undefined,
        "wednesday": undefined,
        "thursday": undefined,
        "friday": undefined,
        "saturday": undefined,
        "sunday": undefined,
    };

    private static readonly DAY_NAMES_SHORT: Record<string, void> = {
        "mon": undefined,
        "tue": undefined,
        "wed": undefined,
        "thu": undefined,
        "fri": undefined,
        "sat": undefined,
        "sun": undefined,
    };

    private static readonly MONTH_INDICES: Record<string, number> = {
        "jan": 1,
        "feb": 2,
        "mar": 3,
        "apr": 4,
        "may": 5,
        "jun": 6,
        "jul": 7,
        "aug": 8,
        "sep": 9,
        "oct": 10,
        "nov": 11,
        "dec": 12,
    };

    private constructor()
    {
        // Static-only utility surface — instantiation is meaningless.
    }

    /**
     * Parses an HTTP date header value. Tries each format in order
     * of likelihood (IMF-fixdate first), returning the first match.
     * Throws {@link InvalidHttpDateError} if no format matches.
     */
    public static parse(input: string): Instant
    {
        const result = HttpDateParser.tryParse(input);

        if (result.isError())
        {
            throw result.error;
        }

        return result.value;
    }

    public static tryParse(input: string): Result<Instant, InvalidHttpDateError>
    {
        const imfFixdate = HttpDateParser.tryImfFixdate(input);

        if (imfFixdate !== null)
        {
            return Result.ok(imfFixdate);
        }

        const rfc850 = HttpDateParser.tryRfc850(input);

        if (rfc850 !== null)
        {
            return Result.ok(rfc850);
        }

        const asctime = HttpDateParser.tryAsctime(input);

        if (asctime !== null)
        {
            return Result.ok(asctime);
        }

        return Result.error(new InvalidHttpDateError(input));
    }

    private static tryImfFixdate(input: string): Instant | null
    {
        const match = HttpDatePatterns.imfFixdate.exec(input);

        if (match === null)
        {
            return null;
        }

        if (!(match[1].toLowerCase() in HttpDateParser.DAY_NAMES_SHORT))
        {
            return null;
        }

        const month = HttpDateParser.MONTH_INDICES[match[3].toLowerCase()];

        if (month === undefined)
        {
            return null;
        }

        return HttpDateParser.assembleUtcInstant(
            Number.parseInt(match[4], 10),
            month,
            Number.parseInt(match[2], 10),
            Number.parseInt(match[5], 10),
            Number.parseInt(match[6], 10),
            Number.parseInt(match[7], 10)
        );
    }

    private static tryRfc850(input: string): Instant | null
    {
        const match = HttpDatePatterns.rfc850.exec(input);

        if (match === null)
        {
            return null;
        }

        if (!(match[1].toLowerCase() in HttpDateParser.DAY_NAMES_LONG))
        {
            return null;
        }

        const month = HttpDateParser.MONTH_INDICES[match[3].toLowerCase()];

        if (month === undefined)
        {
            return null;
        }

        // RFC 850 uses a two-digit year. The framework follows the
        // RFC 6265 windowing convention: anything 70-99 is treated as
        // 1970-1999; anything 00-69 as 2000-2069. This matches the
        // approach every browser cookie parser takes and matches the
        // "no dates earlier than the Unix epoch make sense as an
        // HTTP-date" assumption baked into the wire format.
        const twoDigitYear = Number.parseInt(match[4], 10);
        const fullYear = twoDigitYear >= 70 ? 1900 + twoDigitYear : 2000 + twoDigitYear;

        return HttpDateParser.assembleUtcInstant(
            fullYear,
            month,
            Number.parseInt(match[2], 10),
            Number.parseInt(match[5], 10),
            Number.parseInt(match[6], 10),
            Number.parseInt(match[7], 10)
        );
    }

    private static tryAsctime(input: string): Instant | null
    {
        const match = HttpDatePatterns.asctime.exec(input);

        if (match === null)
        {
            return null;
        }

        if (!(match[1].toLowerCase() in HttpDateParser.DAY_NAMES_SHORT))
        {
            return null;
        }

        const month = HttpDateParser.MONTH_INDICES[match[2].toLowerCase()];

        if (month === undefined)
        {
            return null;
        }

        // The day field of asctime pads with a leading space for
        // single-digit days (`Sun Nov  6 ...`). `parseInt` tolerates
        // the space transparently.
        return HttpDateParser.assembleUtcInstant(
            Number.parseInt(match[7], 10),
            month,
            Number.parseInt(match[3].trim(), 10),
            Number.parseInt(match[4], 10),
            Number.parseInt(match[5], 10),
            Number.parseInt(match[6], 10)
        );
    }

    /**
     * Builds the UTC {@link Instant} for a validated set of broken-down
     * fields, returning `null` if any field falls outside its calendar/
     * clock range. The validation is delegated to
     * {@link LocalDate.of} and {@link LocalTime.of} so the rules — month
     * 1-12, day 1-N for the actual length of that month (including
     * leap-year correctness for Feb 29), hour 0-23, minute 0-59, second
     * 0-59 — stay in lockstep with the rest of the framework's strict
     * field model.
     *
     * Strict validation is essential for HTTP-date inputs: the wire
     * format reaches the framework from network peers, so a caller-
     * controlled malformed value (`If-Modified-Since: Sun, 32 Nov 1994
     * 25:60:60 GMT`) must surface as `Result.error`, not silently roll
     * into a different "valid" Instant via `Date.UTC` overflow. The
     * rolled value would still be a perfectly usable Instant, which
     * cache-conditional middleware (304 Not Modified, etc.) would
     * happily compare against — letting an attacker shift the
     * comparison anchor by hours or days without the request ever
     * looking malformed.
     */
    private static assembleUtcInstant(
        year: number,
        month: number,
        day: number,
        hour: number,
        minute: number,
        second: number
    ): Instant | null
    {
        try
        {
            LocalDate.of(year, month, day);
            LocalTime.of(hour, minute, second);
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return null;
            }
            throw error;
        }

        const epochMilliseconds = LuxonAdapter.assembleUtcEpochMilliseconds(year, month, day, hour, minute, second, 0);
        return Instant.fromEpochMilliseconds(epochMilliseconds);
    }
}
