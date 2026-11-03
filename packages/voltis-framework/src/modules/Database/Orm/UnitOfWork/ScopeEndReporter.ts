import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { PartMembership } from "@voltis/modules/Database/Orm/Parts/PartMembership";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import { SnapshotDiff } from "@voltis/modules/Database/Orm/UnitOfWork/SnapshotDiff";
import type { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * What the unit of work reports when a request scope ends having
 * completed: staged writes that were never committed, and callbacks
 * queued with `afterCommit()` that no commit ever took — leaving those
 * a commit still running holds to that commit — in every
 * environment, since a forgotten commit is lost work and a log line is
 * how it is found; and tracked objects changed but never staged,
 * outside production unless `database.orm.warnUnstagedChangesInProduction`
 * asks for it there too, since that check compares every tracked
 * object. An object changed when its write shape differs from its
 * snapshot, or the parts it owns differ from the parts it owned; the
 * parts of a staged aggregate are written with it, so they are not
 * reported. A scope that failed reports nothing: its staged writes and
 * callbacks were abandoned on purpose. Each warning names counts, and
 * the tables they fall in where there are any, never a value.
 */
export class ScopeEndReporter
{
    public static readonly displayName: string = "ScopeEndReporter";

    private readonly settings: UnitOfWorkSettings;

    public constructor(settings: UnitOfWorkSettings)
    {
        this.settings = settings;
    }

    public report(state: UnitOfWorkState, outcome: ScopeOutcome): void
    {
        if (outcome.outcome === "failed")
        {
            return;
        }

        this.reportStagedWritesNeverCommitted(state);
        this.reportCallbacksNeverRun(state);

        if (this.settings.reportsUnstagedChanges)
        {
            this.reportChangesNeverStaged(state);
        }
    }

    private reportStagedWritesNeverCommitted(state: UnitOfWorkState): void
    {
        const stagedEntries = state.stagedEntriesNoCommitIsWriting();

        if (stagedEntries.length === 0)
        {
            return;
        }

        const stagedWritesByTable: Record<string, number> = {};

        for (const stagedEntry of stagedEntries)
        {
            const tableName = PersistedSubject.tableNameOf(stagedEntry.binding.table);
            stagedWritesByTable[tableName] = (stagedWritesByTable[tableName] ?? 0) + 1;
        }

        log().channel("Database").warn(
            `The unit of work ended with ${ScopeEndReporter.countOf(stagedEntries.length, "staged write")} that ` +
            `${stagedEntries.length === 1 ? "was" : "were"} never committed, so nothing staged was written. Call ` +
            `commit() to write staged changes; to drop them on purpose, call discard() and then clear().`,
            { stagedWriteCount: stagedEntries.length, stagedWritesByTable: stagedWritesByTable }
        );
    }

    /**
     * Callbacks queued with `afterCommit()` wait for the next `commit()`,
     * which runs them once its writes stand, or hands them to the
     * transaction around it; a `transactional()` does not take them when
     * its work returns. One queued inside a transaction that no commit
     * inside took is dropped and reported at that transaction's COMMIT
     * (`TransactionEndReporter`). What is still waiting when the scope
     * ends never runs, and this is how it is found: a callback queued
     * after the scope's last commit outside any transaction, or inside
     * one whose COMMIT comes after the scope ends — an in-process
     * command's, or `runInScope()` work inside its caller's transaction.
     */
    private reportCallbacksNeverRun(state: UnitOfWorkState): void
    {
        const waitingCallbackCount = state.waitingCallbackCountNoCommitHolds;

        if (waitingCallbackCount === 0)
        {
            return;
        }

        log().channel("Database").warn(
            `The unit of work ended with ${ScopeEndReporter.countOf(waitingCallbackCount, "after-commit callback")} ` +
            `still waiting, so ${waitingCallbackCount === 1 ? "it" : "they"} never ran: afterCommit() runs a callback ` +
            `after the next commit(), and no commit followed ${waitingCallbackCount === 1 ? "it" : "them"}. Call ` +
            `commit() after queuing a callback, or pass it as transactional()'s afterCommit option.`,
            { waitingCallbackCount: waitingCallbackCount }
        );
    }

    private reportChangesNeverStaged(state: UnitOfWorkState): void
    {
        const changedObjectsByTable: Record<string, number> = {};
        let changedObjectCount = 0;
        const trackedEntries = [...state.identityMap.trackedEntries()];
        const writtenWithStagedOwner = ScopeEndReporter.partsOfStagedOwners(trackedEntries, state);

        for (const { trackedObject, record } of trackedEntries)
        {
            if (state.stagedSet.operationFor(trackedObject) !== null || writtenWithStagedOwner.has(trackedObject))
            {
                continue;
            }

            const ownsOtherParts = PartMembership.isSame(record.ownedChildren, PartMembership.childrenOf(record.binding, trackedObject)) === false;

            const hasChangedSinceSnapshot = SnapshotDiff.changedColumns(
                record.binding.readWriteShape(trackedObject),
                record.snapshot,
                record.binding.managedColumns
            ).length > 0;

            if (hasChangedSinceSnapshot === false && ownsOtherParts === false)
            {
                continue;
            }

            const tableName = PersistedSubject.tableNameOf(record.binding.table);
            changedObjectsByTable[tableName] = (changedObjectsByTable[tableName] ?? 0) + 1;
            changedObjectCount += 1;
        }

        if (changedObjectCount === 0)
        {
            return;
        }

        log().channel("Database").warn(
            `The unit of work ended with ${ScopeEndReporter.countOf(changedObjectCount, "tracked object")} changed ` +
            `but never staged, so the changes were not written. Stage each object whose changes should be ` +
            `written before committing.`,
            { changedObjectCount: changedObjectCount, changedObjectsByTable: changedObjectsByTable }
        );
    }

    /**
     * The tracked parts that staged aggregates write with them, so the
     * report does not count them as changes that were never staged.
     *
     * A part is never staged on its own: its aggregate's root is staged,
     * and the root's commit writes every part the root owns, at every
     * level. So a part changed under a staged root is not a lost change.
     * It is written when the root commits, and if the root never commits,
     * the root itself is reported as a staged write never committed.
     *
     * It works down from each staged object through the parts its record
     * lists — the parts it owned when loaded or after its last commit,
     * which are the tracked parts its commit updates or deletes — then
     * through those parts' own parts, collecting each part once.
     */
    private static partsOfStagedOwners(trackedEntries: readonly TrackedObjectEntry[], state: UnitOfWorkState): ReadonlySet<object>
    {
        const entriesByObject = new Map(trackedEntries.map((entry) => [entry.trackedObject, entry]));
        const writtenParts = new Set<object>();
        const ownersToWalk = trackedEntries.filter((entry) => state.stagedSet.operationFor(entry.trackedObject) !== null);

        for (let ownerEntry = ownersToWalk.pop(); ownerEntry !== undefined; ownerEntry = ownersToWalk.pop())
        {
            for (const ownedPart of [...ownerEntry.record.ownedChildren.values()].flat())
            {
                const partEntry = entriesByObject.get(ownedPart);

                if (writtenParts.has(ownedPart) === false)
                {
                    writtenParts.add(ownedPart);

                    if (partEntry !== undefined)
                    {
                        ownersToWalk.push(partEntry);
                    }
                }
            }
        }

        return writtenParts;
    }

    private static countOf(count: number, singularNoun: string): string
    {
        return `${count} ${singularNoun}${count === 1 ? "" : "s"}`;
    }
}
