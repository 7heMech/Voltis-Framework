import { DateTimeError } from "#voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a local wall-clock time is constructed for a zone in
 * which that time occurs twice (the autumn DST "fall-back" overlap)
 * and the caller asked for strict resolution with
 * `{ disambiguation: 'reject' }`.
 *
 * Example: in `Europe/London`, 01:30 on the last Sunday of October
 * happens once as `01:30 BST` (+01:00) and again as `01:30 GMT` (+00:00).
 * Without an explicit `disambiguation` override the framework picks the
 * earlier offset (`'compatible'` policy). Callers that need a definite
 * answer pass `{ disambiguation: 'reject' }` and catch this error.
 */
export class AmbiguousLocalTimeError extends DateTimeError
{
    public static override readonly displayName: string = "AmbiguousLocalTimeError";

    public override readonly code = "ambiguous-local-time" as const;
    public readonly zone: string;
    public readonly localTimeIso: string;

    public constructor(localTimeIso: string, zone: string, options?: { cause?: unknown })
    {
        super(
            `Local time '${localTimeIso}' is ambiguous in zone '${zone}' — it occurs twice ` +
            `because of a DST 'fall-back' transition. Pass { disambiguation: 'earlier' } or ` +
            `{ disambiguation: 'later' } to choose explicitly.`,
            options
        );
        this.name = "AmbiguousLocalTimeError";
        this.zone = zone;
        this.localTimeIso = localTimeIso;
    }
}
