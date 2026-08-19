import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A physical connection could not be ESTABLISHED — refused socket,
 * failed authentication, TLS negotiation failure, connect timeout.
 * Distinct from `ConnectionLostError`, which is an established
 * connection dying mid-use.
 *
 * `targetDescription` is the redacted target form
 * (`postgres://user:***@host:port/db`) — passwords never appear in
 * messages. The original driver error rides in `cause`.
 */
export class ConnectionFailedError extends DatabaseError
{
    public static override readonly displayName: string = "ConnectionFailedError";

    public override readonly code = "database-connection-failed" as const;
    public readonly targetDescription: string;

    public constructor(targetDescription: string, failureDetail: string | null, options?: { cause?: unknown })
    {
        super(
            `Could not establish a database connection to ${targetDescription}` +
            `${failureDetail === null ? "." : ` — ${failureDetail}.`}`,
            options
        );
        this.name = "ConnectionFailedError";
        this.targetDescription = targetDescription;
    }
}
