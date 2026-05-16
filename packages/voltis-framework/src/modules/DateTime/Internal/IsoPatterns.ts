/**
 * Strict ISO 8601 regular-expression patterns used by every parsing
 * entry point in the DateTime module.
 *
 * The patterns intentionally reject reduced-precision forms that the
 * JavaScript `Date` constructor (and Luxon's `DateTime.fromISO` without
 * explicit options) would otherwise silently coerce. An API expecting
 * `"2024-05-09"` should reject `"2024"` outright, not interpret it as
 * January 1st midnight.
 *
 * This class is `Luxon`-free — every pattern is pure RegExp. The
 * DateTime types call `LuxonAdapter` only after these patterns have
 * already confirmed the input shape, so Luxon never sees an input it
 * could plausibly mis-parse.
 *
 * Centralising the patterns here keeps the grammar discoverable in one
 * place, lets the patterns be referenced by name elsewhere (e.g. by
 * `HttpDateParser` or future format helpers) without leaking them as
 * loose file-scope constants, and matches the framework's "class-first"
 * convention for stateless utility surfaces.
 */
export class IsoPatterns
{
    public static readonly displayName: string = "IsoPatterns";

    /**
     * Calendar date in extended ISO form (`YYYY-MM-DD`) with optional
     * leading sign for the extended-year notation. The minimum year
     * width is four digits — wider is allowed for distant historical /
     * future dates per the ISO 8601 spec.
     */
    public static readonly localDate: RegExp = /^[+-]?\d{4,}-\d{2}-\d{2}$/u;

    /**
     * Time of day in extended form (`HH:MM:SS` with optional fractional
     * seconds of one to nine digits). Seconds are required — partial
     * `HH:MM` forms are rejected so the type's storage stays
     * unambiguous.
     */
    public static readonly localTime: RegExp = /^\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?$/u;

    /**
     * Local datetime — calendar date + `T` + time of day, no offset.
     * The date and time portions reuse the strict patterns above.
     */
    public static readonly localDateTime: RegExp = /^[+-]?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?$/u;

    /**
     * Instant — calendar date + `T` + time of day + offset (`Z` or
     * `±HH:MM`). The offset is mandatory; an instant without an offset
     * would be ambiguous about the global moment it identifies.
     *
     * Offset range is constrained to `±00:00` ... `±23:59` to match
     * TC39 Temporal's cap and the IANA TZ database (no real zone
     * exceeds `±14:00` in practice). The previous form `[+-]\d{2}:\d{2}`
     * silently accepted impossible offsets like `+25:00` and `+99:00`
     * — the regex passed, the parser computed `offsetMinutes` from
     * the bogus hour, and downstream `ZonedDateTime.fromInstant`
     * dropped the offset to `0` when the bracket-less input was
     * pinned to zone `UTC`. The misconfiguration vanished silently.
     */
    public static readonly instant: RegExp = /^[+-]?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

    /**
     * Zoned datetime — instant pattern with an optional Temporal
     * extended IANA zone suffix in square brackets (e.g.
     * `2024-05-09T12:00:00+01:00[Europe/London]`).
     *
     * The zone-bracket part is the only place the framework departs
     * from pure ISO 8601 — it's the canonical TC39 Temporal form and
     * we accept it for forward-compatibility with
     * `Temporal.ZonedDateTime.from(...)`.
     *
     * Offset range is constrained per {@link instant} — see that
     * pattern's JSDoc for the rationale.
     */
    public static readonly zonedDateTime: RegExp = /^[+-]?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)(?:\[([A-Za-z][A-Za-z0-9_+\-./]*)\])?$/u;

    /**
     * ISO 8601 duration designator grammar. Accepts the full
     * `PnYnMnDTnHnMnS` form *or* a standalone `PnW`, with optional
     * decimal fractions on the smallest component. Negative durations
     * are written `-PT15M`, `-P1D`, etc. — the leading sign is
     * captured.
     *
     * Three structural rules — all ISO 8601 §4.4.3 — are enforced at
     * the pattern level so the parser never sees an input that
     * silently coerces to a zero-valued or otherwise-invalid duration:
     *
     *  1. `(?!$)` after `P` rejects a bare `'P'` (no designators).
     *  2. `(?=\d)` after `T` rejects a bare `'PT'` (or `'P1YT'`, etc.)
     *     — the spec explicitly forbids a `T` designator that is not
     *     followed by at least one time component.
     *  3. The week designator `W` appears in its own branch of the
     *     alternation — `P3W` is valid, but `P1W1D`, `P1Y1W`, `P1M2W`
     *     are not. ISO 8601 §4.4.3.3 mandates that when `W` is used,
     *     no other designator may be present. A previous version of
     *     this pattern placed `W` in-line with the other components
     *     and silently accepted illegal mixed forms.
     *
     * Named capture groups make the parser side easier to read and
     * insulate it from regex shape changes — adding or reordering
     * groups in this pattern only affects the names, not numeric
     * indices.
     */
    public static readonly duration: RegExp =
        /^(?<sign>-)?P(?!$)(?:(?<weeks>\d+(?:\.\d+)?)W|(?:(?<years>\d+(?:\.\d+)?)Y)?(?:(?<months>\d+(?:\.\d+)?)M)?(?:(?<days>\d+(?:\.\d+)?)D)?(?:T(?=\d)(?:(?<hours>\d+(?:\.\d+)?)H)?(?:(?<minutes>\d+(?:\.\d+)?)M)?(?:(?<seconds>\d+(?:\.\d+)?)S)?)?)$/u;

    private constructor()
    {
        // Static-only utility surface — instantiation is meaningless.
        // This blocks any usage of new at compile time.
    }
}
