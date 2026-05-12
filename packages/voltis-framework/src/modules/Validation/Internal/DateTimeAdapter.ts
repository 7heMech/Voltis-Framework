import { DateTime } from "luxon";

/**
 * Internal datetime wrapper. The validation module uses Luxon for ISO
 * parsing, format parsing, and comparison — but the framework's public
 * surface only ever exposes native JavaScript `Date` objects. Userland
 * never imports Luxon directly; this adapter is the boundary.
 *
 * The single export is the `DateTimeAdapter` value object. Each method
 * takes plain inputs (`string | Date`) and returns either a native `Date`
 * or a tagged `ParseResult`. No Luxon types leak.
 */

export type ParseResult =
    | { readonly ok: true; readonly date: Date }
    | { readonly ok: false; readonly reason: string };

/**
 * Matches an ISO 8601 string that carries at least day-level precision.
 *
 * Luxon's `DateTime.fromISO` is intentionally permissive — it accepts
 * reduced-precision forms like `"2024"` (year only), `"2024-01"`
 * (year-month), and `"2024-W21"` / `"2024W21"` (week only) by filling
 * in the missing components (January 1st at midnight, etc.). Userland
 * asking for a date via `v.date()` almost never wants that behaviour:
 * an API expecting `"2024-05-09"` should reject `"2024"` outright,
 * not silently coerce it to New Year's Day. We pre-filter the input
 * against this pattern so partial forms are rejected at the adapter
 * boundary before Luxon ever sees them.
 *
 * Accepted prefixes (each optionally followed by a `T`-prefixed time
 * component):
 *  - `YYYY-MM-DD`   extended calendar date
 *  - `YYYY-DDD`     extended ordinal date (day-of-year)
 *  - `YYYY-Www-D`   extended week date (week + weekday)
 *  - `YYYYMMDD`     basic calendar date (8 digits)
 *  - `YYYYDDD`      basic ordinal date (7 digits)
 *  - `YYYYWwwD`     basic week date with weekday
 *
 * Extended-year notation (`+YYYYYY`, `-YYYYYY`) is permitted on the
 * extended forms for completeness with the ISO 8601 spec. Time-only
 * inputs (e.g. `"09:24:15"`) are deliberately rejected — Luxon would
 * otherwise resolve them against "today", which is rarely the
 * intended semantic for a `Date`-shaped field.
 */
const FULL_ISO_DATE_FORM = /^(?:[+-]?\d{4,}-\d{2}-\d{2}|[+-]?\d{4,}-\d{3}|[+-]?\d{4,}-W\d{2}-\d|\d{4}W\d{3}|\d{8}|\d{7})(?:T.*)?$/;

export const DateTimeAdapter = {
    /**
     * Parse an ISO 8601 string into a native `Date`. Returns a
     * tagged result so callers can surface a precise reason on failure.
     *
     * Inputs are first checked against `FULL_ISO_DATE_FORM` so partial
     * ISO forms (`"2024"`, `"2024-01"`, `"2024-W21"`, time-only) are
     * rejected before they reach Luxon's permissive parser.
     */
    parseIso: function(input: string): ParseResult
    {
        if (!FULL_ISO_DATE_FORM.test(input))
        {
            return {
                ok: false,
                reason: "Expected a full ISO 8601 date (at least YYYY-MM-DD); partial forms such as 'YYYY' or 'YYYY-MM' are not accepted."
            };
        }

        const parsed = DateTime.fromISO(input);

        if (!parsed.isValid)
        {
            return { ok: false, reason: parsed.invalidExplanation ?? "Invalid ISO 8601 date." };
        }

        return { ok: true, date: parsed.toJSDate() };
    },

    /**
     * Parse a string against an explicit Luxon format token string.
     */
    parseFormat: function(input: string, format: string): ParseResult
    {
        const parsed = DateTime.fromFormat(input, format);

        if (!parsed.isValid)
        {
            return { ok: false, reason: parsed.invalidExplanation ?? `Does not match format '${format}'.` };
        }

        return { ok: true, date: parsed.toJSDate() };
    },

    /**
     * Coerce an arbitrary input (string or Date) into a `Date`. Strings
     * are parsed as ISO 8601 by default, or via the supplied format
     * token string when provided.
     */
    fromValue: function(input: Date | string, format?: string): ParseResult
    {
        if (input instanceof Date)
        {
            if (Number.isNaN(input.getTime()))
            {
                return { ok: false, reason: "Invalid Date." };
            }

            return { ok: true, date: input };
        }

        if (format !== undefined)
        {
            return DateTimeAdapter.parseFormat(input, format);
        }

        return DateTimeAdapter.parseIso(input);
    },

    /**
     * Three-way comparison between two `Date` values. Returns -1/0/1
     * with the obvious semantics. Used by every Date comparison rule.
     *
     * **Precondition: both inputs must be valid `Date` instances** —
     * that is, `getTime()` must return a finite number, not `NaN`.
     * Invalid `Date` objects (e.g. `new Date("not-a-date")`) produce
     * `NaN` from `getTime()`, and IEEE 754 makes every `<` and `>`
     * comparison against `NaN` return `false`. A naive
     * `if (a < b)` / `if (a > b)` ladder would fall through to
     * `return 0`, silently reporting every invalid date as "equal"
     * to every bound — which would cause `AfterOrEqualRule`
     * (`< 0` is the failure condition) and `BeforeOrEqualRule`
     * (`> 0`) to wrongly accept invalid input that should never
     * have reached them.
     *
     * The validation pipeline already filters invalid dates upstream
     * at three layers — `assertValidDateBound` in each Date rule's
     * constructor (catches literal `Date` bounds at schema-build
     * time), `DateField.coerceInput` for the value at runtime, and
     * `coerceBound` for runtime-resolved bounds (both via
     * `fromValue`). This throw is the final trip-wire for any
     * future caller that slips past all three rather than a
     * surface a user normally trips. Failing loud here is the right
     * trade — a 500 with a clear stack pointing at the bypass is
     * easier to diagnose than a 200 with silently wrong validation.
     */
    compare: function(left: Date, right: Date): -1 | 0 | 1
    {
        const leftMillis = left.getTime();
        const rightMillis = right.getTime();

        if (Number.isNaN(leftMillis) || Number.isNaN(rightMillis))
        {
            throw new Error(
                "DateTimeAdapter.compare received an invalid Date. Callers must filter out invalid dates upstream (e.g. via DateTimeAdapter.fromValue) before invoking compare."
            );
        }

        if (leftMillis < rightMillis)
        {
            return -1;
        }

        if (leftMillis > rightMillis)
        {
            return 1;
        }

        return 0;
    },
} as const;
