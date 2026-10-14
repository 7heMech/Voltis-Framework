import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { PartMembership } from "@voltis/modules/Database/Orm/Parts/PartMembership";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";
import type { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * What the unit of work reports when a request scope ends having
 * completed: staged writes that were never committed, in every
 * environment, since a forgotten commit is lost data and a log line is
 * how it is found; and tracked objects changed but never staged,
 * outside production unless `database.orm.warnUnstagedChangesInProduction`
 * asks for it there too, since that check compares every tracked
 * object. An object changed when its write shape differs from its
 * snapshot, or the parts it owns differ from the parts it owned; the
 * parts of a staged aggregate are written with it, so they are not
 * reported. A scope that failed reports nothing: its staged writes were
 * abandoned on purpose. Both warnings name tables and counts, never a
 * value.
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

        if (this.settings.reportsUnstagedChanges)
        {
            this.reportChangesNeverStaged(state);
        }
    }

    private reportStagedWritesNeverCommitted(state: UnitOfWorkState): void
    {
        const stagedEntries = state.stagedSet.entries();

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
            `commit() to write staged changes, or discard() when dropping them is intended.`,
            { stagedWriteCount: stagedEntries.length, stagedWritesByTable: stagedWritesByTable }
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

            if (ScopeEndReporter.hasChangedSinceSnapshot(trackedObject, record) === false && ownsOtherParts === false)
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

    /**
     * Whether an object's current write shape differs from its snapshot
     * in any column either one holds, compared by value.
     */
    private static hasChangedSinceSnapshot(trackedObject: object, record: PersistenceRecord): boolean
    {
        const currentWriteShape = record.binding.readWriteShape(trackedObject);
        const columnPropertyNames = new Set([...Object.keys(record.snapshot), ...Object.keys(currentWriteShape)]);

        for (const columnPropertyName of columnPropertyNames)
        {
            if (DomainBridge.valuesEqual(currentWriteShape[columnPropertyName], record.snapshot[columnPropertyName]) === false)
            {
                return true;
            }
        }

        return false;
    }

    private static countOf(count: number, singularNoun: string): string
    {
        return `${count} ${singularNoun}${count === 1 ? "" : "s"}`;
    }
}
