import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a string is supplied as an IANA time zone (e.g.
 * `'Europe/London'`, `'America/New_York'`) but the underlying
 * timezone database does not recognise it.
 *
 * Typo and casing checks are the caller's responsibility — zone names
 * are case-sensitive per the IANA spec (`Europe/London` is valid;
 * `europe/london` is not).
 */
export class InvalidZoneError extends DateTimeError
{
    public static override readonly displayName: string = "InvalidZoneError";

    public override readonly code = "invalid-zone" as const;
    public readonly zone: string;

    public constructor(zone: string, options?: { cause?: unknown })
    {
        super(
            `'${zone}' is not a recognised IANA time zone. ` +
            `Zone names are case-sensitive — use forms like 'Europe/London' or 'America/New_York'.`,
            options
        );
        this.name = "InvalidZoneError";
        this.zone = zone;
    }
}
