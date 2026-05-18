import { InvalidFormatError } from "@voltis/modules/DateTime/Errors/InvalidFormatError";

/**
 * Descriptive metadata for a single format token. Carried alongside
 * the token name so future docs generators, IDE tooling, and the
 * forthcoming `docs/datetime/` reference can introspect the grammar
 * without re-stating it.
 */
export type FormatTokenDefinition = {
    readonly description: string;
    readonly example: string;
};

/**
 * One piece of a tokenised format string. Either a recognised Voltis
 * token (a key in `FormatTokens.DEFINITIONS`) or a literal run that
 * is passed through to the underlying formatter verbatim.
 */
export type FormatSegment =
    | { readonly kind: "token"; readonly value: string }
    | { readonly kind: "literal"; readonly value: string };

/**
 * The Voltis-owned datetime format-token grammar.
 *
 * This class is the **sole** authority on which format tokens
 * `.format(token, ...)` calls and the validators' `{ format }`
 * option accept. The `LuxonAdapter` consults this class before
 * handing any format string to Luxon; nothing else in the framework
 * is permitted to short-circuit it. That means:
 *
 *  - Adding or renaming a Luxon token does not silently change
 *    Voltis's public surface.
 *  - Typos in user-supplied format strings fail with a clear,
 *    position-aware diagnostic instead of producing a string that
 *    looks valid but means something different.
 *  - When TC39 Temporal lands and the underlying engine moves off
 *    Luxon, this file defines the migration surface: each token
 *    becomes a translation entry, not a surprise.
 *
 * The currently-supported tokens are a deliberate subset of the
 * Unicode CLDR / Luxon vocabulary. The choice favours readable,
 * unambiguous tokens for the common ISO and locale cases; the more
 * exotic Luxon tokens (week year, ordinals, era markers, ISO
 * day-of-week numerics) are intentionally excluded — userland reaches
 * for `.toIso()` or a Temporal polyfill when those matter.
 *
 * Quoting rules mirror Luxon for backward intuition: text inside
 * single quotes is treated as a literal, and `''` inside a quoted run
 * is an escaped single quote. Unquoted letters MUST belong to the
 * supported token set; unknown letters are a hard error, never silent
 * pass-through.
 */
export class FormatTokens
{
    public static readonly displayName: string = "FormatTokens";

    /**
     * The supported token table. The keys form the public grammar;
     * the values are diagnostic metadata for tooling and docs.
     *
     * Keys are intentionally ordered by length (longest-first) so the
     * authoring view roughly groups token families together — `yyyy`
     * before `yy`, `MMMM` before `MMM` before `MM` before `M`, etc.
     * Runtime longest-match is driven by `TOKEN_NAMES_LONGEST_FIRST`
     * which sorts explicitly; key order here is for readers.
     */
    public static readonly DEFINITIONS = {
        // Year
        "yyyy": { description: "4-digit year", example: "2024" },
        "yy": { description: "2-digit year (00–99)", example: "24" },

        // Month
        "MMMM": { description: "Full month name (locale-aware)", example: "May" },
        "MMM": { description: "Short month name (locale-aware)", example: "May" },
        "MM": { description: "2-digit month (01–12)", example: "05" },
        "M": { description: "1-or-2-digit month (1–12)", example: "5" },

        // Day of month
        "dd": { description: "2-digit day of month (01–31)", example: "09" },
        "d": { description: "1-or-2-digit day of month (1–31)", example: "9" },

        // Day of week
        "EEEE": { description: "Full weekday name (locale-aware)", example: "Thursday" },
        "EEE": { description: "Short weekday name (locale-aware)", example: "Thu" },

        // Hour (24h and 12h variants)
        "HH": { description: "2-digit hour, 24-hour clock (00–23)", example: "13" },
        "H": { description: "1-or-2-digit hour, 24-hour clock (0–23)", example: "13" },
        "hh": { description: "2-digit hour, 12-hour clock (01–12)", example: "01" },
        "h": { description: "1-or-2-digit hour, 12-hour clock (1–12)", example: "1" },

        // Minute
        "mm": { description: "2-digit minute (00–59)", example: "05" },
        "m": { description: "1-or-2-digit minute (0–59)", example: "5" },

        // Second
        "ss": { description: "2-digit second (00–59)", example: "09" },
        "s": { description: "1-or-2-digit second (0–59)", example: "9" },

        // Sub-second
        "SSS": { description: "3-digit millisecond (000–999)", example: "012" },

        // AM / PM
        "a": { description: "AM / PM marker (locale-aware)", example: "PM" },

        // Offset
        "XXX": { description: "Zone offset with colon, or 'Z' for UTC", example: "+01:00" },
        "xx": { description: "Zone offset without colon", example: "+0100" },
    } as const;

    /**
     * Tokens sorted longest-first so the greedy matcher prefers
     * `yyyy` over `yy` over (the deliberately unsupported) `y`.
     * Computed once at class initialisation; the underlying set is
     * frozen by `as const`.
     */
    private static readonly TOKEN_NAMES_LONGEST_FIRST: readonly string[] =
        Object.keys(FormatTokens.DEFINITIONS).sort((left, right) => right.length - left.length);

    /**
     * Validates that the supplied format string contains only
     * recognised Voltis tokens, quoted literals, and non-letter
     * punctuation. Throws {@link InvalidFormatError} otherwise.
     *
     * Intended use:
     *  - At validator-construction time, so a schema author's typo
     *    fails at boot rather than silently rejecting every input.
     *  - Inside `LuxonAdapter` before any format string reaches
     *    Luxon, so the framework's grammar — not Luxon's — defines
     *    the public surface.
     */
    public static validate(format: string): void
    {
        // Throw via the tokeniser, which already produces precise
        // position-aware diagnostics. Discarding the segments keeps
        // the public surface minimal — callers that need the parsed
        // structure use `tokenise` directly.
        FormatTokens.tokenise(format);
    }

    /**
     * Splits the supplied format string into tokens and literals.
     * Throws {@link InvalidFormatError} on any unknown letter run or
     * unterminated literal.
     *
     * Exposed primarily for documentation / introspection tools; the
     * runtime hot path goes through {@link validate}.
     */
    public static tokenise(format: string): readonly FormatSegment[]
    {
        const segments: FormatSegment[] = [];
        let cursor = 0;

        while (cursor < format.length)
        {
            const character = format[cursor]!;

            if (character === "'")
            {
                const { literal, nextCursor } = FormatTokens.consumeQuotedLiteral(format, cursor);
                segments.push({ kind: "literal", value: literal });
                cursor = nextCursor;
                continue;
            }

            if (FormatTokens.isLetter(character))
            {
                const matched = FormatTokens.findLongestTokenAt(format, cursor);

                if (matched === null)
                {
                    const unknownEnd = FormatTokens.findEndOfLetterRun(format, cursor);
                    const unknown = format.slice(cursor, unknownEnd);
                    throw new InvalidFormatError(
                        format,
                        `Unknown token ${JSON.stringify(unknown)} at position ${cursor}. ` +
                        `Wrap literal letters in single quotes (e.g. '${unknown}') or use a supported token — ` +
                        `see DateTime/Internal/FormatTokens.ts for the full table.`
                    );
                }

                // After matching a token, if the next character is the
                // same letter as the token's last character, the user
                // has written a longer letter run than any single token
                // in that family covers (e.g. `MMMMM` after `MMMM`,
                // `yyyyy` after `yyyy`). That's almost always a typo;
                // emit a precise error pointing at the whole run rather
                // than silently splitting into surprising sub-tokens.
                const lastCharOfMatched = matched.charAt(matched.length - 1);
                const peekIndex = cursor + matched.length;

                if (peekIndex < format.length && format.charAt(peekIndex) === lastCharOfMatched)
                {
                    const runEnd = FormatTokens.findEndOfLetterRun(format, cursor);
                    const run = format.slice(cursor, runEnd);
                    throw new InvalidFormatError(
                        format,
                        `Unknown token ${JSON.stringify(run)} at position ${cursor}. ` +
                        `Did you mean ${JSON.stringify(matched)}? ` +
                        `Voltis does not extend tokens by repetition beyond their documented widths — ` +
                        `see DateTime/Internal/FormatTokens.ts for the full table.`
                    );
                }

                segments.push({ kind: "token", value: matched });
                cursor += matched.length;
                continue;
            }

            segments.push({ kind: "literal", value: character });
            cursor++;
        }

        return segments;
    }

    /**
     * Consumes a single-quoted literal run starting at `start`
     * (which must point at the opening `'`). Returns the unquoted
     * literal text and the position immediately after the closing
     * quote. `''` inside a literal collapses to a single `'`.
     */
    private static consumeQuotedLiteral(format: string, start: number): { literal: string; nextCursor: number }
    {
        let literal = "";
        let cursor = start + 1;

        while (cursor < format.length)
        {
            if (format[cursor] === "'")
            {
                if (format[cursor + 1] === "'")
                {
                    literal += "'";
                    cursor += 2;
                    continue;
                }

                return { literal: literal, nextCursor: cursor + 1 };
            }

            literal += format[cursor];
            cursor++;
        }

        throw new InvalidFormatError(
            format,
            `Unterminated quoted literal starting at position ${start}. ` +
            `Close the literal with a matching single quote.`
        );
    }

    private static findLongestTokenAt(format: string, position: number): string | null
    {
        for (const token of FormatTokens.TOKEN_NAMES_LONGEST_FIRST)
        {
            if (format.startsWith(token, position))
            {
                return token;
            }
        }

        return null;
    }

    private static findEndOfLetterRun(format: string, position: number): number
    {
        let cursor = position;

        while (cursor < format.length && FormatTokens.isLetter(format[cursor]!))
        {
            cursor++;
        }

        return cursor;
    }

    private static isLetter(character: string): boolean
    {
        const code = character.charCodeAt(0);
        return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    }
}
