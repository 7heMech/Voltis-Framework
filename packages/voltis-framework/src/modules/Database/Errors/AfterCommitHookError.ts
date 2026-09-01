import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * An `afterCommit` hook failed under the `"throw"` hook-failure mode
 * (`afterCommitHookFailure`). The COMMIT itself had already stood
 * when the hook ran, so the database changes are durable — only the
 * hook's own side effects are in doubt, and the hook's failure rides
 * `cause`. Under the default `"log"` mode this class is never thrown:
 * failing hooks are logged at error level and the queue continues.
 *
 * Thrown by the runner after connection release, never translated
 * from the server.
 */
export class AfterCommitHookError extends DatabaseError
{
    public static override readonly displayName: string = "AfterCommitHookError";

    public override readonly code = "database-after-commit-hook-failed" as const;
    public readonly connectionName: string;

    /** 1-based position of the failing hook in registration order. */
    public readonly hookPosition: number;

    public constructor(connectionName: string, hookPosition: number, options?: { cause?: unknown })
    {
        super(
            `An afterCommit hook (position ${hookPosition}) on connection '${connectionName}' failed — ` +
            `the transaction had already COMMITTED, so the database changes are durable and only the ` +
            `hook's side effects are in doubt (failure attached as cause). Hooks after it were not run. ` +
            `Thrown because 'afterCommitHookFailure' is "throw"; the default "log" mode reports hook ` +
            `failures at error level instead.`,
            options
        );
        this.name = "AfterCommitHookError";
        this.connectionName = connectionName;
        this.hookPosition = hookPosition;
    }
}
