import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { StagedEntry } from "@voltis/modules/Database/Orm/Types/StagedEntry";
import type { TransactionCommitOutcome } from "@voltis/modules/Database/Types/TransactionCommitListener";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * What the unit of work reports when a transaction's COMMIT is sent
 * with work its own code staged or queued still waiting: writes staged
 * inside the transaction that no `commit()` inside it took, so they
 * were never written, and callbacks queued inside it that no commit
 * took, so they never ran. Both are dropped when they are reported —
 * a later commit must not write them outside the transaction they
 * belong to — and both warn in every environment, since a forgotten
 * commit is lost work and a log line is how it is found. A transaction
 * that rolls back reports nothing: its work was abandoned on purpose.
 * Each warning names tables and counts, never a value.
 */
export class TransactionEndReporter
{
    public static readonly displayName: string = "TransactionEndReporter";

    public static report(
        connectionName: string,
        outcome: TransactionCommitOutcome,
        droppedEntries: readonly StagedEntry[],
        droppedCallbackCount: number
    ): void
    {
        const ending = outcome === "committed" ? "committed" : "ended with its COMMIT lost";

        if (droppedEntries.length > 0)
        {
            const droppedWritesByTable: Record<string, number> = {};

            for (const droppedEntry of droppedEntries)
            {
                const tableName = PersistedSubject.tableNameOf(droppedEntry.binding.table);
                droppedWritesByTable[tableName] = (droppedWritesByTable[tableName] ?? 0) + 1;
            }

            log().channel("Database").warn(
                `The transaction on '${connectionName}' ${ending} with ` +
                `${TransactionEndReporter.countOf(droppedEntries.length, "staged write")} that no commit() inside ` +
                `it took, so ${droppedEntries.length === 1 ? "it was" : "they were"} never written and ` +
                `${droppedEntries.length === 1 ? "is" : "are"} dropped. Call commit() inside transactional() ` +
                `before its work returns.`,
                { connection: connectionName, droppedWriteCount: droppedEntries.length, droppedWritesByTable: droppedWritesByTable }
            );
        }

        if (droppedCallbackCount > 0)
        {
            log().channel("Database").warn(
                `The transaction on '${connectionName}' ${ending} with ` +
                `${TransactionEndReporter.countOf(droppedCallbackCount, "after-commit callback")} queued inside it ` +
                `that no commit() inside it took, so ${droppedCallbackCount === 1 ? "it" : "they"} never ran and ` +
                `${droppedCallbackCount === 1 ? "is" : "are"} dropped. Call commit() after queuing a callback, or ` +
                `pass it as transactional()'s afterCommit option.`,
                { connection: connectionName, droppedCallbackCount: droppedCallbackCount }
            );
        }
    }

    private static countOf(count: number, singularNoun: string): string
    {
        return `${count} ${singularNoun}${count === 1 ? "" : "s"}`;
    }
}
