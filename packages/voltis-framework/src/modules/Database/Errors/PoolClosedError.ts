import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";

/**
 * An acquire arrived during or after `ConnectionPool.drain()`
 * — the pool is winding down for shutdown and hands out nothing new.
 * Queries racing a graceful shutdown fail loud with this rather than
 * hanging on a pool that will never serve them.
 */
export class PoolClosedError extends DatabaseError
{
    public static override readonly displayName: string = "PoolClosedError";

    public override readonly code = "database-pool-closed" as const;
    public readonly connectionName: string;
    public readonly side: ConnectionSide;

    public constructor(connectionName: string, side: ConnectionSide, options?: { cause?: unknown })
    {
        super(
            `The '${connectionName}' (${side}) database pool is closed — it has been ` +
            `drained for shutdown and connections can no longer be acquired from it.`,
            options
        );
        this.name = "PoolClosedError";
        this.connectionName = connectionName;
        this.side = side;
    }
}
