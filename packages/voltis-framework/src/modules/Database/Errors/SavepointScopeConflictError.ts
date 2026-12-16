import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";
import type { SavepointScopeConflictDetails, SavepointScopeWork } from "#voltis/modules/Database/Types/SavepointScopeConflictDetails";

/**
 * Work broke the order savepoint scopes run in. A transaction is one
 * connection with ONE savepoint stack, ordered by statement, so it
 * cannot hold two scopes side by side: a statement that runs while
 * another branch's savepoint is open is undone with that savepoint
 * although its caller saw success, and releasing a savepoint destroys
 * every savepoint opened after it. So while a scope is open only work
 * started inside it may use the transaction, a scope may not finish
 * while one inside it is still open, and the transaction may not
 * commit while one is open. Refused before anything is sent;
 * `conflict` names the rule.
 */
export class SavepointScopeConflictError extends DatabaseError
{
    public static override readonly displayName: string = "SavepointScopeConflictError";

    public override readonly code = "database-savepoint-scope-conflict" as const;
    public readonly connectionName: string;
    public readonly conflict: SavepointScopeConflict;

    public constructor(connectionName: string, details: SavepointScopeConflictDetails, options?: { cause?: unknown })
    {
        super(SavepointScopeConflictError.messageFor(connectionName, details), options);
        this.name = "SavepointScopeConflictError";
        this.connectionName = connectionName;
        this.conflict = details.conflict;
    }

    private static messageFor(connectionName: string, details: SavepointScopeConflictDetails): string
    {
        switch (details.conflict)
        {
            case SavepointScopeConflict.OutsideOpenScope:
                return `${SavepointScopeConflictError.describeWork(details.work)} on connection '${connectionName}' ` +
                    `from outside the open savepoint scope (savepoint '${details.openScope}'). While a scope is ` +
                    `open, only work started inside it may use the transaction — anything else would run inside ` +
                    `that savepoint and be undone with it. Await the scope before running other work on the ` +
                    `transaction, or move that work inside it.`;
            case SavepointScopeConflict.ScopeEnded:
                return `${SavepointScopeConflictError.describeWork(details.work)} on connection '${connectionName}' ` +
                    `from savepoint '${details.endedScope}', which has already ` +
                    `${details.endedAs === "abandoned" ? "been rolled back with the scope around it" : "rolled back"}. ` +
                    `Work a failed scope started and did not await cannot outlive it — it would survive the ` +
                    `rollback that undid the rest of the scope. Await everything a scope starts before the scope ` +
                    `returns.`;
            case SavepointScopeConflict.ChildScopeOpen:
                if (details.reportedBy === "inner scope")
                {
                    return `Savepoint '${details.openScope}' on connection '${connectionName}' was still open when ` +
                        `the scope around it finished, so it was rolled back with it. Await every savepoint() and ` +
                        `nested transaction() a scope starts before the scope returns.`;
                }

                return `Savepoint '${details.scope}' on connection '${connectionName}' finished while savepoint ` +
                    `'${details.openScope}' inside it was still open, so it rolled back: releasing it would have ` +
                    `destroyed the inner savepoint under work that was still running. Await every savepoint() and ` +
                    `nested transaction() a scope starts before the scope returns.`;
            case SavepointScopeConflict.ScopeOpenAtCommit:
                if (details.settledAsRolledBack)
                {
                    return `The transaction on connection '${connectionName}' was asked to commit while savepoint ` +
                        `'${details.openScope}' was still open, so it rolled back instead: COMMIT would have kept ` +
                        `that scope's unfinished work. Await every savepoint() and nested transaction() before the ` +
                        `callback returns.`;
                }

                return `commit() on connection '${connectionName}' was refused while savepoint ` +
                    `'${details.openScope}' was still open: COMMIT would have kept that scope's unfinished work. ` +
                    `Await the scope first — the transaction is still open, so commit() or rollback() can follow.`;
            default:
                return SavepointScopeConflictError.unknownConflict(details);
        }
    }

    private static describeWork(work: SavepointScopeWork): string
    {
        switch (work)
        {
            case "statement":
                return "A statement was issued";
            case "stream":
                return "A stream was opened";
            case "savepoint scope":
                return "A savepoint scope was entered";
            case "hook":
                return "A hook was registered";
            case "queue push":
                return "A job, or a delivery to a queued listener, was queued inside the transaction";
            case "after-commit work":
                return "Work that waits for the transaction's COMMIT was handed to it";
            case "rollback listener":
                return "A rollback listener was registered";
            case "unit-of-work change":
                return "An object was staged, removed, restored or unstaged, the staged writes discarded, or an " +
                    "after-commit callback queued,";
            default:
                return SavepointScopeConflictError.unknownWork(work);
        }
    }

    private static unknownConflict(details: never): never
    {
        throw new Error(`unknown savepoint-scope conflict '${String((details as { conflict: unknown }).conflict)}'`);
    }

    private static unknownWork(work: never): never
    {
        throw new Error(`unknown savepoint-scope work '${String(work)}'`);
    }
}
