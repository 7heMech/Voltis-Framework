import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import type { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type { PoolStats } from "#voltis/modules/Database/Types/PoolStats";

/**
 * A caller's acquire ran past `pool.acquireTimeoutMs` — waiting in the
 * FIFO queue, or on a connection the pool was opening on its behalf
 * (the window is one shared ceiling covering both). The message embeds
 * a live pool snapshot so an exhausted pool describes itself at the
 * failure site — no separate stats call needed to understand why the
 * acquire starved, and the `creating` gauge distinguishes a stalled
 * connection establishment from a genuinely busy pool.
 */
export class ConnectionAcquireTimeoutError extends DatabaseError
{
    public static override readonly displayName: string = "ConnectionAcquireTimeoutError";

    public override readonly code = "database-acquire-timeout" as const;
    public readonly connectionName: string;
    public readonly side: ConnectionSide;
    public readonly timeoutMs: number;
    public readonly poolStats: PoolStats;

    public constructor(
        connectionName: string,
        side: ConnectionSide,
        timeoutMs: number,
        poolStats: PoolStats,
        poolMax: number,
        options?: { cause?: unknown }
    )
    {
        super(
            `Acquiring a connection from the '${connectionName}' (${side}) pool timed out ` +
            `after ${timeoutMs}ms — ${poolStats.inUse}/${poolMax} connections in use, ` +
            `${poolStats.creating} creating, ${poolStats.waiting} callers waiting. ` +
            `Raise pool.max, reduce query time, or check for connection leaks.`,
            options
        );
        this.name = "ConnectionAcquireTimeoutError";
        this.connectionName = connectionName;
        this.side = side;
        this.timeoutMs = timeoutMs;
        this.poolStats = poolStats;
    }
}
