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

export const DateTimeAdapter = {
    /**
     * Parse an ISO 8601 string into a native `Date`. Returns a
     * tagged result so callers can surface a precise reason on failure.
     */
    parseIso: function(input: string): ParseResult
    {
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
     */
    compare: function(left: Date, right: Date): -1 | 0 | 1
    {
        const leftMillis = left.getTime();
        const rightMillis = right.getTime();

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
