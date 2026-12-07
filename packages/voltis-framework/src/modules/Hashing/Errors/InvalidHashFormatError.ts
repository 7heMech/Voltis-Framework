import { HashingError } from "@voltis/modules/Hashing/Errors/HashingError";
import { ErrorLogDetails } from "@voltis/modules/Logging/ErrorLogDetails";

/**
 * Returned (inside a `Result.error(...)`) by `Hash.inspect` and held
 * privately inside `Hash.needsRehash` / `Hash.verify` when a stored
 * hash cannot be parsed.
 *
 * The PHC string format (`$argon2id$v=19$m=…,t=…,p=…$<salt>$<hash>`)
 * is robust enough that real production data shouldn't hit this path
 * — when it fires, the most likely cause is a column mix-up (the value
 * is some other column type), a truncation on the way into the DB, or
 * an attempt to verify a hash produced by a third-party tool with an
 * incompatible format. Surfacing the offending input (truncated to a
 * reasonable length) helps diagnose all three.
 */
export class InvalidHashFormatError extends HashingError
{
    public static override readonly displayName: string = "InvalidHashFormatError";

    public override readonly code = "hashing-invalid-hash-format" as const;
    public readonly input: string;

    public constructor(input: string, reason: string, options?: { cause?: unknown })
    {
        super(
            `Stored hash could not be parsed: ${reason}. ` +
            `Input (truncated): '${truncateForDiagnostics(input)}'.`,
            options
        );
        this.name = "InvalidHashFormatError";
        this.input = input;

        // The input is a stored password hash; the message carries only its
        // start, and a log writes no more of it than that.
        ErrorLogDetails.leaveOut(this, ["input"]);
    }
}

function truncateForDiagnostics(input: string): string
{
    const maximumLength = 64;
    if (input.length <= maximumLength)
    {
        return input;
    }
    return `${input.slice(0, maximumLength)}…`;
}
