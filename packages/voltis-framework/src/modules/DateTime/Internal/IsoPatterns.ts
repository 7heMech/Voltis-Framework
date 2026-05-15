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
     */
    public static readonly instant: RegExp = /^[+-]?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;

    /**
     * Zoned datetime — instant pattern with an optional Temporal
     * extended IANA zone suffix in square brackets (e.g.
     * `2024-05-09T12:00:00+01:00[Europe/London]`).
     *
     * The zone-bracket part is the only place the framework departs
     * from pure ISO 8601 — it's the canonical TC39 Temporal form and
     * we accept it for forward-compatibility with
     * `Temporal.ZonedDateTime.from(...)`.
     */
    public static readonly zonedDateTime: RegExp = /^[+-]?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})(?:\[([A-Za-z][A-Za-z0-9_+\-./]*)\])?$/u;

    /**
     * ISO 8601 duration designator grammar. Accepts the full
     * `PnYnMnWnDTnHnMnS` form with optional decimal fractions on the
     * smallest component. Negative durations are written `-PT15M`,
     * `-P1D`, etc. — the leading sign is captured.
     *
     * Two structural rules — both ISO 8601 §4.4.3 — are enforced at
     * the pattern level so the parser never sees an input that
     * silently coerces to a zero-valued duration:
     *
     *  1. `(?!$)` after `P` rejects a bare `'P'` (no designators).
     *  2. `(?=\d)` after `T` rejects a bare `'PT'` (or `'P1YT'`, etc.)
     *     — the spec explicitly forbids a `T` designator that is not
     *     followed by at least one time component.
     */
    public static readonly duration: RegExp = /^(-)?P(?!$)(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?=\d)(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/u;

    private constructor()
    {
        // Static-only utility surface — instantiation is meaningless.
        // This blocks any usage of new at compile time.
    }
}
