import { LuxonAdapter } from "@voltis/modules/DateTime/Internal/LuxonAdapter";

/**
 * Emitter for HTTP `Date`-style header values per RFC 7231
 * §7.1.1.1 / §7.1.1.2.
 *
 * The framework only ever emits the modern `IMF-fixdate` form per the
 * RFC's MUST clause: "A sender that generates HTTP-date values MUST
 * generate them in the IMF-fixdate format." The two obsolete formats
 * (`RFC 850`, `asctime`) are accepted on the parse side for
 * backwards-compatibility with very old origins, but never produced
 * here.
 *
 * Vocabulary tables are duplicated rather than shared with
 * {@link HttpDateParser} on purpose: the parser indexes
 * lowercase-keyed lookup tables for case-tolerant input; the formatter
 * indexes integer arrays for cheap output. The two surfaces are
 * naturally aligned — the spec fixes both sets of names — and
 * decoupling them keeps each direction's hot path free of
 * conditional plumbing.
 */
export class HttpDateFormatter
{
    public static readonly displayName: string = "HttpDateFormatter";

    private static readonly DAY_NAMES_SHORT: readonly string[] = [
        "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat",
    ];

    private static readonly MONTH_NAMES_SHORT: readonly string[] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];

    private constructor()
    {
        // Static-only utility surface — instantiation is meaningless.
    }

    /**
     * Formats the supplied epoch instant as an RFC 7231 IMF-fixdate
     * string (e.g. `Sun, 06 Nov 1994 08:49:37 GMT`).
     *
     * The output is always in GMT/UTC per the spec — there is no zone
     * argument — and the wire format truncates to second precision
     * (no fractional seconds). Going through the `LuxonAdapter` keeps
     * the only native-`Date` construction in the adapter, preserving
     * the module's "every Date lives behind one seam" rule.
     */
    public static formatImfFixdate(epochMilliseconds: number): string
    {
        const date = LuxonAdapter.newDateFromEpochMilliseconds(epochMilliseconds);

        const dayOfWeek = HttpDateFormatter.DAY_NAMES_SHORT[date.getUTCDay()];
        const day = HttpDateFormatter.pad2(date.getUTCDate());
        const month = HttpDateFormatter.MONTH_NAMES_SHORT[date.getUTCMonth()];
        const year = HttpDateFormatter.pad4(date.getUTCFullYear());
        const hour = HttpDateFormatter.pad2(date.getUTCHours());
        const minute = HttpDateFormatter.pad2(date.getUTCMinutes());
        const second = HttpDateFormatter.pad2(date.getUTCSeconds());

        return `${dayOfWeek}, ${day} ${month} ${year} ${hour}:${minute}:${second} GMT`;
    }

    private static pad2(value: number): string
    {
        return value < 10 ? `0${value}` : String(value);
    }

    private static pad4(value: number): string
    {
        // Years are very rarely <1000 in HTTP traffic, but the spec
        // pins the field width at 4 digits — `0001` is a valid
        // IMF-fixdate year even if no real wire ever carries it.
        if (value >= 1000)
        {
            return String(value);
        }

        if (value >= 100)
        {
            return `0${value}`;
        }

        if (value >= 10)
        {
            return `00${value}`;
        }

        return `000${value}`;
    }
}
