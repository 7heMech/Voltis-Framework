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
 * commit is lost work and a log line is how it is found. Writes staged
 * inside a read-only transaction are dropped the same way, but no
 * commit inside it could have taken them — a commit with writes is
 * refused there — so their warning says to stage and commit them after
 * it ends instead. A transaction that rolls back reports none of that:
 * its work was abandoned on purpose. What a rollback does report is a
 * write staged outside the transaction that a commit inside it took: it
 * was not the abandoned work's own, and it is not staged again. Each
 * warning names tables and counts, never a value.
 */
export class TransactionEndReporter
{
    public static readonly displayName: string = "TransactionEndReporter";

    public static report(
        connectionName: string,
        isReadOnlyTransaction: boolean,
        outcome: TransactionCommitOutcome,
        droppedEntries: readonly StagedEntry[],
        droppedCallbackCount: number
    ): void
    {
        const ending = outcome === "committed" ? "committed" : "ended with its COMMIT lost";

        if (droppedEntries.length > 0)
        {
            const remedy = isReadOnlyTransaction
                ? `The transaction was read-only, and refuses a commit with writes: stage and commit ` +
                  `${droppedEntries.length === 1 ? "the write" : "the writes"} after it ends, or in a read-write ` +
                  `transaction.`
                : "Call commit() inside transactional() before its work returns.";

            log().channel("Database").warn(
                `The transaction on '${connectionName}' ${ending} with ` +
                `${TransactionEndReporter.countOf(droppedEntries.length, "staged write")} that no commit() inside ` +
                `it took, so ${droppedEntries.length === 1 ? "it was" : "they were"} never written and ` +
                `${droppedEntries.length === 1 ? "is" : "are"} dropped. ${remedy}`,
                { connection: connectionName, droppedWriteCount: droppedEntries.length, droppedWritesByTable: TransactionEndReporter.countByTable(droppedEntries) }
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

    /**
     * Reports a rollback undoing writes staged outside the transaction
     * that a commit inside it took. They are no longer staged, and a
     * retried attempt's work stages again only what it staged itself, so
     * the retry succeeds without writing them.
     */
    public static reportUndoneOutsideWrites(connectionName: string, undoneEntries: readonly StagedEntry[]): void
    {
        const isOneWrite = undoneEntries.length === 1;

        log().channel("Database").warn(
            `A rollback on '${connectionName}' undid ${TransactionEndReporter.countOf(undoneEntries.length, "write")} ` +
            `staged outside the transaction, which a commit() inside it had taken. ${isOneWrite ? "It is" : "They are"} ` +
            `no longer staged, so a retried attempt does not write ${isOneWrite ? "it" : "them"}, and nothing will ` +
            `until ${isOneWrite ? "it is" : "they are"} staged again. Stage writes inside transactional()'s work.`,
            { connection: connectionName, undoneWriteCount: undoneEntries.length, undoneWritesByTable: TransactionEndReporter.countByTable(undoneEntries) }
        );
    }

    private static countByTable(entries: readonly StagedEntry[]): Record<string, number>
    {
        const countsByTable: Record<string, number> = {};

        for (const entry of entries)
        {
            const tableName = PersistedSubject.tableNameOf(entry.binding.table);

            countsByTable[tableName] = (countsByTable[tableName] ?? 0) + 1;
        }

        return countsByTable;
    }

    private static countOf(count: number, singularNoun: string): string
    {
        return `${count} ${singularNoun}${count === 1 ? "" : "s"}`;
    }
}
