import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a command (or a `fail(...)` call) produces an exit code
 * outside the process contract. Exit statuses are a single POSIX byte:
 * only integers from 0 to 255 survive `process.exit`, and anything
 * else is silently truncated (256 becomes 0 — a failure reported as
 * success). Rejecting the value loud at the normalisation point is
 * what keeps that truncation from ever lying about an outcome.
 */
export class InvalidExitCodeError extends ConsoleError
{
    public static override readonly displayName: string = "InvalidExitCodeError";

    public override readonly code = "invalid-exit-code" as const;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "InvalidExitCodeError";
    }
}
