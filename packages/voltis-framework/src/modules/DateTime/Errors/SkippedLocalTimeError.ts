import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a local wall-clock time is constructed for a zone in
 * which that time does not exist (the spring DST "spring-forward" gap)
 * and the caller asked for strict resolution with
 * `{ disambiguation: 'reject' }`.
 *
 * Example: in `Europe/London`, 01:30 on the last Sunday of March does
 * not exist — clocks jump straight from `01:00 GMT` to `02:00 BST`. Without
 * an explicit `disambiguation` override the framework bumps the value to
 * the next valid time (`'compatible'` policy). Callers that need a
 * definite answer pass `{ disambiguation: 'reject' }` and catch this error.
 */
export class SkippedLocalTimeError extends DateTimeError
{
    public static override readonly displayName: string = "SkippedLocalTimeError";

    public override readonly code = "skipped-local-time" as const;
    public readonly zone: string;
    public readonly localTimeIso: string;

    public constructor(localTimeIso: string, zone: string, options?: { cause?: unknown })
    {
        super(
            `Local time '${localTimeIso}' does not exist in zone '${zone}' — it falls inside ` +
            `a DST 'spring-forward' gap. Pass { disambiguation: 'earlier' } or ` +
            `{ disambiguation: 'later' } to resolve to the adjacent valid time.`,
            options
        );
        this.name = "SkippedLocalTimeError";
        this.zone = zone;
        this.localTimeIso = localTimeIso;
    }
}
