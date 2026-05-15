import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a `Duration` that carries calendar units (years, months)
 * is asked to convert to a fixed-length representation
 * (`toMillis()`, `toSeconds()`) for which calendar units have no
 * well-defined value.
 *
 * A "month" is not a fixed number of seconds — it can be 28, 29, 30, or
 * 31 days depending on which month and which year. Reducing `P1M` to
 * milliseconds requires a reference instant; without one we refuse
 * rather than guess.
 *
 * Workarounds:
 *  - `duration.total('hours')` accepts the lossy reduction explicitly.
 *  - `instant.plus(duration).toEpochMillis() - instant.toEpochMillis()`
 *    answers the question with a chosen reference point.
 */
export class UnsupportedDurationUnitError extends DateTimeError
{
    public static override readonly displayName: string = "UnsupportedDurationUnitError";

    public override readonly code = "unsupported-duration-unit" as const;
    public readonly operation: string;

    public constructor(operation: string, options?: { cause?: unknown })
    {
        super(
            `Cannot call ${operation}() on a Duration that carries calendar units (years, months) — ` +
            `they have no fixed length. Use .total(unit) for an explicit lossy reduction, or apply the ` +
            `duration to an Instant and subtract.`,
            options
        );
        this.name = "UnsupportedDurationUnitError";
        this.operation = operation;
    }
}
