import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A connection was requested after `DatabaseManager.shutdown()` — the
 * whole database layer is closed, so `db()` / `DB.*` / `connection()`
 * hand out nothing new. The manager-level sibling of
 * `PoolClosedError`: that one fires when an already-held connection
 * object touches its drained pool, this one fires at the door — and
 * it fires for EVERY connection name, including one never used before
 * shutdown, so late work cannot conjure a fresh, never-drained pool on
 * the way down.
 */
export class DatabaseClosedError extends DatabaseError
{
    public static override readonly displayName: string = "DatabaseClosedError";

    public override readonly code = "database-closed" as const;
    public readonly connectionName: string;

    public constructor(connectionName: string, options?: { cause?: unknown })
    {
        super(
            `The database layer is closed — it has been shut down and the '${connectionName}' ` +
            `connection can no longer be opened. Work racing a graceful shutdown should treat ` +
            `this as "the application is stopping".`,
            options
        );
        this.name = "DatabaseClosedError";
        this.connectionName = connectionName;
    }
}
