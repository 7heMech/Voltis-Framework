import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a string fails strict ISO 8601 duration parsing
 * (e.g. `"P1DT2H"`, `"PT15M"`, `"P3M"`).
 *
 * The duration parser accepts the full ISO 8601 designator grammar
 * with years (`Y`), months (`M`), weeks (`W`), days (`D`), hours
 * (`H`), minutes (`M` after `T`), and seconds (`S`). Mixed weeks +
 * other components are rejected per the spec.
 */
export class InvalidDurationError extends DateTimeError
{
    public static override readonly displayName: string = "InvalidDurationError";

    public override readonly code = "invalid-duration" as const;
    public readonly input: string;

    public constructor(input: string, reason?: string, options?: { cause?: unknown })
    {
        const reasonClause = reason !== undefined ? ` ${reason}` : "";
        super(
            `Input ${JSON.stringify(input)} is not a valid ISO 8601 duration (e.g. 'P1DT2H', 'PT15M').${reasonClause}`,
            options
        );
        this.name = "InvalidDurationError";
        this.input = input;
    }
}
