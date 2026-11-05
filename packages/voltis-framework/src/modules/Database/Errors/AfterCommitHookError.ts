import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * An `afterCommit` hook failed under the `"throw"` hook-failure mode
 * (`afterCommitHookFailure`). The COMMIT itself had already stood
 * when the hook ran, so the database changes are durable — only the
 * hook's own side effects are in doubt, and the hook's failure rides
 * `cause`. Under the default `"log"` mode this class is never thrown:
 * failing hooks are logged at error level and the queue continues.
 * The unit of work's `afterCommit()` callbacks follow the same mode,
 * and so do the hooks behind them that release a commit's domain
 * events and deliver the events declared on it. They also run after a
 * `commit()` that had nothing to write outside any transaction, which
 * involves no connection, so a failure there has `connectionName`
 * `null`; inside a transaction they are queued for its COMMIT and fail
 * as its hooks do, naming its connection.
 *
 * Thrown after the connection is released, never translated from the
 * server.
 */
export class AfterCommitHookError extends DatabaseError
{
    public static override readonly displayName: string = "AfterCommitHookError";

    public override readonly code = "database-after-commit-hook-failed" as const;
    /**
     * The connection whose commit the hook followed, or `null` for a
     * unit-of-work callback after a commit with nothing to write,
     * outside any transaction.
     */
    public readonly connectionName: string | null;

    /**
     * 1-based position of the failing hook in the order the hooks run: a
     * commit's callbacks, then its domain event releases, then its
     * declared events.
     */
    public readonly hookPosition: number;

    public constructor(connectionName: string | null, hookPosition: number, options?: { cause?: unknown })
    {
        super(AfterCommitHookError.messageFor(connectionName, hookPosition), options);
        this.name = "AfterCommitHookError";
        this.connectionName = connectionName;
        this.hookPosition = hookPosition;
    }

    private static messageFor(connectionName: string | null, hookPosition: number): string
    {
        if (connectionName === null)
        {
            return `An afterCommit callback (position ${hookPosition}) failed (failure attached as cause). It ran ` +
                `after a commit() that had nothing to write, so no data was at stake. The callbacks queued after ` +
                `this one were not run. Thrown because 'afterCommitHookFailure' is "throw"; the default "log" ` +
                `mode logs a failed callback at error level and still runs the rest.`;
        }

        return `An afterCommit hook (position ${hookPosition}) on connection '${connectionName}' failed (failure ` +
            `attached as cause). The transaction had already COMMITTED, so the database changes are durable and ` +
            `only the hook's side effects are in doubt. The hooks registered after this one were not run. Thrown ` +
            `because 'afterCommitHookFailure' is "throw"; the default "log" mode logs a failed hook at error ` +
            `level and still runs the rest.`;
    }
}
