import { DateTimeError } from "#voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a string is supplied as an IANA time zone (e.g.
 * `'Europe/London'`, `'America/New_York'`) but the input is not a
 * recognised canonical IANA name.
 *
 * Two failure modes flow through this error:
 *
 *   - **Unknown zone.** The platform's IANA database does not name
 *     the input at all (typo in spelling, fabricated name, empty
 *     string). The underlying `RangeError` from `Intl.DateTimeFormat`
 *     is preserved as `cause`.
 *
 *   - **Non-canonical case.** The input names a real zone but in
 *     the wrong case (`'europe/london'`) or via a deprecated alias
 *     the platform canonicalises to a different name (e.g.
 *     `'Asia/Calcutta'` on runtimes that canonicalise to
 *     `'Asia/Kolkata'`). In this case `canonicalSuggestion` carries
 *     the canonical form for caller-side `"did you mean..."`
 *     diagnostics.
 *
 * Zone names are case-sensitive per the IANA spec — `'Europe/London'`
 * is valid; `'europe/london'` is not. The framework rejects
 * non-canonical case explicitly so downstream string comparisons
 * (`zone === 'Europe/London'`) and the `IanaTimeZone` brand remain
 * trustworthy.
 */
export class InvalidZoneError extends DateTimeError
{
    public static override readonly displayName: string = "InvalidZoneError";

    public override readonly code = "invalid-zone" as const;
    public readonly zone: string;
    public readonly canonicalSuggestion: string | null;

    public constructor(zone: string, options?: { cause?: unknown; canonicalSuggestion?: string })
    {
        const suggestion = options?.canonicalSuggestion ?? null;
        const message = suggestion !== null
            ? `'${zone}' is not the canonical IANA name. Did you mean '${suggestion}'? ` +
              `Zone names are case-sensitive.`
            : `'${zone}' is not a recognised IANA time zone. ` +
              `Zone names are case-sensitive — use forms like 'Europe/London' or 'America/New_York'.`;

        super(message, { cause: options?.cause });
        this.name = "InvalidZoneError";
        this.zone = zone;
        this.canonicalSuggestion = suggestion;
    }
}
