import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";
import type { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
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
 * object. A scope that failed reports nothing: its staged writes were
 * abandoned on purpose. Both warnings name tables and counts, never a
 * value.
 */
export class ScopeEndReporter
{
    public static readonly displayName: string = "ScopeEndReporter";

    private readonly settings: UnitOfWorkSettings;
    private readonly registry: PersistenceRegistry;

    public constructor(settings: UnitOfWorkSettings, registry: PersistenceRegistry)
    {
        this.settings = settings;
        this.registry = registry;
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

        for (const trackedObject of state.identityMap.trackedObjects())
        {
            if (state.stagedSet.operationFor(trackedObject) !== null)
            {
                continue;
            }

            const record = this.registry.recordFor(trackedObject);

            if (record === null)
            {
                throw new Error(
                    "The identity map holds an object the persistence registry has no record of — every tracked " +
                    "object is recorded when it is tracked, so the two have drifted apart."
                );
            }

            if (ScopeEndReporter.hasChangedSinceSnapshot(trackedObject, record) === false)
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
