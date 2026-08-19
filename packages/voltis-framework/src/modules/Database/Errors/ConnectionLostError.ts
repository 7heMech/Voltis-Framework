import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * An ESTABLISHED connection died mid-use — server-side termination,
 * network drop, backend crash. The driver never reconnects: after
 * this fires, the connection is permanently unusable and healing
 * happens at the pool's next checkout boundary, never silently
 * mid-flight.
 *
 * `targetDescription` is the redacted target form
 * (`postgres://user:***@host:port/db`) — passwords never appear in
 * messages. The original driver error rides in `cause`.
 */
export class ConnectionLostError extends DatabaseError
{
    public static override readonly displayName: string = "ConnectionLostError";

    public override readonly code = "database-connection-lost" as const;
    public readonly targetDescription: string;

    public constructor(targetDescription: string, failureDetail: string | null, options?: { cause?: unknown })
    {
        super(
            `The database connection to ${targetDescription} was lost` +
            `${failureDetail === null ? "." : ` — ${failureDetail}.`}`,
            options
        );
        this.name = "ConnectionLostError";
        this.targetDescription = targetDescription;
    }
}
