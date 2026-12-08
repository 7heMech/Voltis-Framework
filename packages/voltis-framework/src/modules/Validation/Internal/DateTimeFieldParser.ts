import { type IanaTimeZone, Instant, LocalDate, LocalDateTime, LocalTime, ZonedDateTime } from "voltis/datetime";
import { resolveDefaultZone } from "@voltis/modules/DateTime/Internal/DefaultZoneResolver";
import { resolveDefaultLocale } from "@voltis/modules/DateTime/Internal/DefaultsResolver";
import { FormatTokens } from "@voltis/modules/DateTime/Internal/FormatTokens";
import { LuxonAdapter } from "@voltis/modules/DateTime/Internal/LuxonAdapter";

/**
 * The single seam between the Validation module and the DateTime
 * module's internals (`FormatTokens`, `LuxonAdapter`,
 * `DefaultsResolver`, `DefaultZoneResolver`). Every other file in
 * `Validation/` is DateTime-internal-unaware; only this class is
 * permitted to reach for `@voltis/modules/DateTime/Internal/*`.
 *
 * Validation field classes (`InstantField`, `LocalDateField`,
 * `LocalDateTimeField`, `LocalTimeField`, `ZonedDateTimeField`) call
 * into this adapter instead of touching the DateTime internals
 * directly. That keeps the dependency boundary one-way and one-place:
 *
 *  - Renaming or restructuring `LuxonAdapter.tryParseWithFormat` /
 *    `FormatTokens.validate` only forces an audit of this file, not
 *    five field files.
 *  - The Luxon-shaped `CalendarDateTimeFields` bag that
 *    `tryParseWithFormat` returns never leaks out into Validation —
 *    every method here resolves to a Voltis-public domain type
 *    (`Instant`, `LocalDate`, …) or `null`.
 *  - Future migration off Luxon, or off `FormatTokens` as the grammar
 *    authority, has one well-defined surface to update.
 *
 * Every parse method returns `null` for any failure path — invalid
 * format inputs (caught upstream by `validateFormat` at field
 * construction time), out-of-range field values that throw
 * `RangeError` on domain-object construction, and precision
 * mismatches. Returning `null` rather than throwing matches the
 * field-validator contract: the field translates `null` into a
 * structured validation error with a user-facing message.
 */
export class DateTimeFieldParser
{
    public static readonly displayName: string = "DateTimeFieldParser";

    /**
     * Captures the IANA zone name from a trailing `[Zone]` suffix on
     * the input string — both a shape check and the extraction point
     * for the format-parse path. Lives here so the bracket grammar
     * cannot drift between the shape-check call site in the field and
     * the parse path inside this adapter.
     *
     * The zone name may not contain `[`, so a match can only start at
     * the input's last `[`, which is where the parse path cuts the
     * suffix off. That also keeps the check's time linear in the
     * input's length. A name that could contain `[` would let the
     * pattern retry from every `[` in the input, so its time would grow
     * with the square of the length, and one field of half a million
     * `[` characters would hold the event loop for about two minutes.
     */
    private static readonly ZONE_BRACKET_SUFFIX = /\[([^[\]]+)\]$/u;

    /**
     * Validates that `format` is a syntactically valid Voltis format
     * token string. Throws {@link InvalidFormatError} otherwise.
     *
     * Intended use: at field-validator construction time, so a schema
     * author's typo fails at boot rather than silently rejecting every
     * input the schema later sees.
     */
    public static validateFormat(format: string): void
    {
        FormatTokens.validate(format);
    }

    /**
     * Returns `true` when the input ends with an `[IANA/Zone]`
     * bracket suffix. The shape check is exposed so the
     * `ZonedDateTimeField` can enforce `requireZoneSuffix` before
     * branching into either the ISO parser or the format-parse path —
     * keeping the bracket grammar in one place.
     */
    public static hasZoneBracket(input: string): boolean
    {
        return DateTimeFieldParser.ZONE_BRACKET_SUFFIX.test(input);
    }

    /**
     * Parses a string against a Voltis format token, interpreting the
     * resulting wall-clock fields as UTC to form an `Instant`. This
     * is the right semantics for canonical Instant inputs (UTC-anchored
     * by definition); for zone-aware parsing use
     * {@link parseToZonedDateTime} with a format that includes a zone
     * token.
     *
     * `precision === 'seconds'` rejects inputs whose parsed
     * millisecond component is non-zero. The adapter always populates
     * the millisecond field (defaulting to `0` when the format string
     * carries no fractional token), so the check is unambiguous.
     */
    public static parseToInstant(
        input: string,
        format: string,
        precision: "seconds" | "milliseconds"
    ): Instant | null
    {
        const parsed = LuxonAdapter.tryParseWithFormat(input, format, resolveDefaultLocale());

        if (parsed.isError())
        {
            return null;
        }

        if (precision === "seconds" && parsed.value.millisecond !== 0)
        {
            return null;
        }

        try
        {
            const epochMilliseconds = LuxonAdapter.assembleUtcEpochMilliseconds(
                parsed.value.year,
                parsed.value.month,
                parsed.value.day,
                parsed.value.hour,
                parsed.value.minute,
                parsed.value.second,
                parsed.value.millisecond
            );
            return Instant.fromEpochMilliseconds(epochMilliseconds);
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return null;
            }
            throw error;
        }
    }

    public static parseToLocalDate(input: string, format: string): LocalDate | null
    {
        const parsed = LuxonAdapter.tryParseWithFormat(input, format, resolveDefaultLocale());

        if (parsed.isError())
        {
            return null;
        }

        try
        {
            return LocalDate.of(parsed.value.year, parsed.value.month, parsed.value.day);
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return null;
            }
            throw error;
        }
    }

    public static parseToLocalDateTime(
        input: string,
        format: string,
        precision: "seconds" | "milliseconds"
    ): LocalDateTime | null
    {
        const parsed = LuxonAdapter.tryParseWithFormat(input, format, resolveDefaultLocale());

        if (parsed.isError())
        {
            return null;
        }

        if (precision === "seconds" && parsed.value.millisecond !== 0)
        {
            return null;
        }

        try
        {
            return LocalDateTime.of(
                parsed.value.year,
                parsed.value.month,
                parsed.value.day,
                parsed.value.hour,
                parsed.value.minute,
                parsed.value.second,
                parsed.value.millisecond
            );
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return null;
            }
            throw error;
        }
    }

    public static parseToLocalTime(
        input: string,
        format: string,
        precision: "seconds" | "milliseconds"
    ): LocalTime | null
    {
        const parsed = LuxonAdapter.tryParseWithFormat(input, format, resolveDefaultLocale());

        if (parsed.isError())
        {
            return null;
        }

        if (precision === "seconds" && parsed.value.millisecond !== 0)
        {
            return null;
        }

        try
        {
            return LocalTime.of(
                parsed.value.hour,
                parsed.value.minute,
                parsed.value.second,
                parsed.value.millisecond
            );
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return null;
            }
            throw error;
        }
    }

    /**
     * Parses a string against a Voltis format token, resolving the
     * wall-clock fields in either:
     *
     *   - the zone from a trailing `[IANA/Zone]` bracket suffix on
     *     the input, when present; or
     *   - the configured default zone (`config('app.timezone')`),
     *     otherwise.
     *
     * Voltis format tokens do not include an IANA zone token, so the
     * bracket suffix is split off the input *before* the format
     * parser sees it — otherwise Luxon would reject the trailing
     * `[Zone]` as junk that doesn't match the format. The split uses
     * the same `ZONE_BRACKET_SUFFIX` regex that {@link hasZoneBracket}
     * exposes, so the shape check and the parse path can never
     * disagree about whether a bracket is present.
     *
     * An input whose bracket names an unknown or non-canonical-case
     * IANA zone (`[europe/london]`, `[Bogus/Zone]`) is rejected via
     * `ZonedDateTime.assertValidZone` — the brand contract is
     * canonical-case-only, so honouring the bracket means we must
     * enforce that contract here too.
     */
    public static parseToZonedDateTime(input: string, format: string): ZonedDateTime | null
    {
        const bracketMatch = DateTimeFieldParser.ZONE_BRACKET_SUFFIX.exec(input);

        let cleanedInput = input;
        let resolvedZone: IanaTimeZone = resolveDefaultZone();

        if (bracketMatch !== null)
        {
            const zoneName = bracketMatch[1];

            if (zoneName === undefined)
            {
                return null;
            }

            try
            {
                ZonedDateTime.assertValidZone(zoneName);
            }
            catch
            {
                return null;
            }

            resolvedZone = zoneName;
            cleanedInput = input.slice(0, input.lastIndexOf("[")).trimEnd();
        }

        const parsed = LuxonAdapter.tryParseWithFormat(cleanedInput, format, resolveDefaultLocale());

        if (parsed.isError())
        {
            return null;
        }

        try
        {
            return ZonedDateTime.of(
                parsed.value.year,
                parsed.value.month,
                parsed.value.day,
                parsed.value.hour,
                parsed.value.minute,
                parsed.value.second,
                parsed.value.millisecond,
                resolvedZone
            );
        }
        catch (error)
        {
            if (error instanceof RangeError)
            {
                return null;
            }
            throw error;
        }
    }
}
