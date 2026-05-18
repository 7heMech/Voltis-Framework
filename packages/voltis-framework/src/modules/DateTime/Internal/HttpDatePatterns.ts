/**
 * Regular-expression grammars for the three historical HTTP `Date`
 * header formats per RFC 7231 §7.1.1.1.
 *
 * All three formats encode a GMT/UTC wall-clock value — there is no
 * zone or offset to capture. `HttpDateParser` further validates the
 * day-of-week and month-name tokens against its vocabulary tables
 * before assembling an {@link Instant}; these patterns only assert
 * structural shape (digit widths, separators, and the literal `GMT`
 * suffix where applicable).
 *
 * Centralised here for the same reason as `IsoPatterns`: the grammar
 * is discoverable in one place, can be referenced by name from future
 * adjacent parsers, and is kept out of the parser class body so the
 * parser file reads as parse logic + vocabulary, not grammar.
 */
export class HttpDatePatterns
{
    public static readonly displayName: string = "HttpDatePatterns";

    /**
     * `IMF-fixdate` — the modern form the framework itself emits, e.g.
     * `Sun, 06 Nov 1994 08:49:37 GMT`. Defined in RFC 5322 / RFC 7231.
     *
     * Capture groups, in order:
     *   1. day-of-week (3 letters, e.g. `Sun`)
     *   2. day-of-month (2 digits)
     *   3. month (3 letters, e.g. `Nov`)
     *   4. year (4 digits)
     *   5. hour, 6. minute, 7. second (2 digits each)
     */
    public static readonly imfFixdate: RegExp = /^([A-Za-z]{3}), (\d{2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/u;

    /**
     * `RFC 850` (obsolete) — `Sunday, 06-Nov-94 08:49:37 GMT`. Uses the
     * long day-of-week name and a two-digit year that `HttpDateParser`
     * windows into 1970–2069 per the RFC 6265 convention.
     *
     * Capture groups, in order:
     *   1. day-of-week (long-form letters, e.g. `Sunday`)
     *   2. day-of-month (2 digits)
     *   3. month (3 letters)
     *   4. two-digit year
     *   5. hour, 6. minute, 7. second (2 digits each)
     */
    public static readonly rfc850: RegExp = /^([A-Za-z]+), (\d{2})-([A-Za-z]{3})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/u;

    /**
     * `asctime` (obsolete) — `Sun Nov  6 08:49:37 1994`. Inherited from
     * the C library's `asctime(3)`. The day-of-month field pads to two
     * characters with a leading space for single-digit days; the
     * character class `[\d ]\d` accepts both `" 6"` and `06`.
     *
     * Capture groups, in order:
     *   1. day-of-week (3 letters)
     *   2. month (3 letters)
     *   3. day-of-month (space-padded, 2 chars)
     *   4. hour, 5. minute, 6. second (2 digits each)
     *   7. year (4 digits)
     */
    public static readonly asctime: RegExp = /^([A-Za-z]{3}) ([A-Za-z]{3}) ([\d ]\d) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/u;

    private constructor()
    {
        // Static-only utility surface — instantiation is meaningless.
    }
}
