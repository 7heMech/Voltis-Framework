import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { ExecutedWrite } from "@voltis/modules/Database/Orm/Types/ExecutedWrite";
import type { OwnedChildren } from "@voltis/modules/Database/Orm/Types/OwnedChildren";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import { ManagedCellReader } from "@voltis/modules/Database/Orm/UnitOfWork/ManagedCellReader";
import type { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import type { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import { log } from "@voltis/modules/Logging/Helpers/log";

/** A plan with writes, the only kind there is anything to apply for. */
type WritesCommitPlan = Extract<CommitPlan, { readonly outcome: "writes" }>;

type ExecutedInsert = Extract<ExecutedWrite, { readonly operation: "insert" }>;
type ExecutedUpdate = Extract<ExecutedWrite, { readonly operation: "update" }>;
type ExecutedPartsDelete = Extract<ExecutedWrite, { readonly operation: "delete-parts" }>;

/**
 * Applies a commit whose writes stand to the objects in memory. A new
 * object takes what its INSERT returned and is tracked under its key,
 * with the row as stored as its snapshot; an updated object takes the
 * values the commit wrote itself — a row takes them all, an entity
 * none — and its snapshot becomes what was written, with its next
 * version, and whether it is retired now; a deleted object, and the
 * tracked parts its removal deleted, stop being tracked, so they are new
 * again, their scope recording the deletion, while a retired one stays
 * tracked, marked retired; an owner whose parts changed records the
 * parts it owns now; and the entries the commit took leave the staged
 * set. A change made to an object while its commit ran is never undone:
 * the snapshot is what the database holds, so the next commit writes
 * it.
 *
 * Every change to the objects and their tracking is undone through the
 * journal if a rollback later undoes the writes. What the commit took
 * from the staged set is not staged again by that undo: a retried
 * attempt stages again. What work inside a transaction unstaged or
 * discarded is a different matter, put back on a rollback by the undos
 * the unit of work registered when the work made the change.
 */
export class CommitApplier
{
    public static readonly displayName: string = "CommitApplier";

    private readonly registry: PersistenceRegistry;

    public constructor(registry: PersistenceRegistry)
    {
        this.registry = registry;
    }

    /** `executedWrites` holds every write the commit's statements ran. */
    public apply(
        plan: WritesCommitPlan,
        executedWrites: readonly ExecutedWrite[],
        state: UnitOfWorkState,
        journal: RollbackJournal
    ): void
    {
        const undoSteps: (() => void)[] = [];

        // Recorded before any change is made; a rollback takes the
        // changes back newest first.
        journal.record(() =>
        {
            for (const undoStep of undoSteps.toReversed())
            {
                undoStep();
            }
        });

        for (const executedWrite of executedWrites)
        {
            switch (executedWrite.operation)
            {
                case "insert":
                    this.trackInserted(executedWrite, state, undoSteps);
                    break;
                case "update":
                    CommitApplier.applyUpdate(executedWrite, undoSteps);
                    break;
                case "delete":
                    this.evictEntry(executedWrite.write.entry, state, undoSteps);
                    break;
                case "delete-parts":
                    this.evictRemovedParts(executedWrite, state, undoSteps);
                    break;
            }
        }

        for (const ownedPartsRefresh of plan.ownedPartsRefreshes)
        {
            CommitApplier.refreshOwnedParts(ownedPartsRefresh.entry, ownedPartsRefresh.ownedChildren, undoSteps);
        }

        // The writes stand, so the next commit must not write them again.
        state.stagedSet.clearCommitted(plan.committedEntries);
    }

    /**
     * After a commit whose outcome is unknown — its COMMIT was sent and
     * the answer lost with the connection — tracks each inserted object
     * whose INSERT ran, as if it stood, so it is never inserted twice and
     * one that never landed fails as `StaleEntityError` on its next
     * update. Updated and removed objects stay as they were, so staging
     * them again writes them again, which is harmless if the first write
     * stood, except on a table with the `versionColumn` option: the first
     * write moved the version on, so a save or a restore staged again
     * fails with `StaleEntityError`, its UPDATE requiring the version
     * loaded. An owner whose parts changed records both the parts it held
     * and the parts it holds now: an inserted part is tracked as stored,
     * and a removed one is deleted again by the next commit, harmlessly if
     * its row is already gone. Every entry the commit took leaves the
     * staged set, so a retried `commit()` writes nothing twice.
     */
    public applyLostCommit(plan: WritesCommitPlan, executedWrites: readonly ExecutedWrite[], state: UnitOfWorkState): number
    {
        let trackedInsertCount = 0;

        for (const executedWrite of executedWrites)
        {
            if (executedWrite.operation === "insert")
            {
                this.trackInserted(executedWrite, state, []);
                trackedInsertCount += 1;
            }
        }

        for (const ownedPartsRefresh of plan.ownedPartsRefreshes)
        {
            CommitApplier.refreshOwnedParts(
                ownedPartsRefresh.entry,
                CommitApplier.unionOf(ownedPartsRefresh.entry.record.ownedChildren, ownedPartsRefresh.ownedChildren),
                []
            );
        }

        // Cleared although the writes may not stand: writing them twice is
        // the worse outcome.
        state.stagedSet.clearCommitted(plan.committedEntries);

        return trackedInsertCount;
    }

    /**
     * A new object takes its stored row and is tracked under the key that
     * row holds. An object this request loaded earlier under that key —
     * its row left the database outside the unit of work — gives the key
     * up and is no longer tracked, so writing it again cannot land on
     * the new row.
     */
    private trackInserted(inserted: ExecutedInsert, state: UnitOfWorkState, undoSteps: (() => void)[]): void
    {
        const insertedObject = inserted.write.stagedObject;
        const binding = inserted.write.binding;
        const key = inserted.storedKey;

        const appliedRow = binding.applyInsertedRow(insertedObject, inserted.storedRow, inserted.write.writeShape);

        undoSteps.push(appliedRow.undo);

        const insertedEntry: TrackedObjectEntry = {
            trackedObject: insertedObject,
            record: {
                owner: state,
                binding: binding,
                key: key,
                snapshot: WriteShapeSnapshot.captureStored(
                    ManagedCellReader.snapshotShape(binding, appliedRow.storedWriteShape, inserted.storedRow),
                    inserted.storedRow
                ),
                ownedChildren: inserted.write.ownedChildren,
                isRetired: ManagedCellReader.isRetired(binding, inserted.storedRow),
            },
        };
        const replacedEntry = state.identityMap.track(binding, key.normalised, insertedEntry);

        this.registry.register(insertedEntry);
        state.warnIfTrackingTooManyObjects();

        // An object whose row a commit deleted, inserted again under a key
        // the application assigns, stands for a stored row once more.
        const placeDeletedFrom = state.placeDeletedByCommit(insertedObject);

        state.withdrawDeletedByCommit(insertedObject);

        if (replacedEntry !== null)
        {
            this.registry.forget(replacedEntry.trackedObject);
            log().channel("Database").warn(
                `A commit inserted a row of table '${PersistedSubject.tableNameOf(binding.table)}' under a key ` +
                `this request had already loaded another object for: the row that object was loaded from had left ` +
                `the database outside the unit of work. That object is no longer tracked.`,
                { table: PersistedSubject.tableNameOf(binding.table) }
            );
        }

        undoSteps.push(() =>
        {
            state.identityMap.forgetEntry(binding, key.normalised, insertedEntry);
            this.registry.forget(insertedObject);

            if (placeDeletedFrom !== null)
            {
                state.recordDeletedByCommit(insertedObject, placeDeletedFrom);
            }

            if (replacedEntry !== null)
            {
                state.identityMap.track(binding, key.normalised, replacedEntry);
                this.registry.register(replacedEntry);
            }
        });
    }

    /**
     * An updated object takes the values the commit wrote itself — the
     * stamped update time, the soft-delete column, the next version —
     * as its binding decides, and its snapshot becomes what was written,
     * with the next version, and whether it is retired now, assigned on
     * its one entry, which the identity map and the registry share. A
     * retirement whose row was already retired or gone takes nothing: the
     * object is held as retired, its values and snapshot as loaded.
     */
    private static applyUpdate(updated: ExecutedUpdate, undoSteps: (() => void)[]): void
    {
        const write = updated.write;
        const entry = write.entry;
        const recordBefore = entry.record;

        // A retirement that found no live row: the row is retired or gone,
        // so the object is held as retired, with nothing written applied.
        if (updated.updatedRow === false)
        {
            entry.record = { ...recordBefore, isRetired: true };
            undoSteps.push(() =>
            {
                entry.record = recordBefore;
            });

            return;
        }

        const versioning = write.versioning;
        const writtenManagedValues: WriteShape = versioning === null
            ? write.managedValues
            : { ...write.managedValues, [versioning.columnPropertyName]: versioning.nextVersion };
        const appliedValues = write.binding.applyUpdatedRow(write.stagedObject, writtenManagedValues, write.writeShape);
        const storedWriteShape: WriteShape = versioning === null
            ? appliedValues.storedWriteShape
            : { ...appliedValues.storedWriteShape, [versioning.columnPropertyName]: versioning.nextVersion };

        undoSteps.push(appliedValues.undo);

        entry.record = {
            ...recordBefore,
            // A column the UPDATE left unwritten still holds what it was
            // loaded with, explicit array bounds included.
            snapshot: WriteShapeSnapshot.captureStored(storedWriteShape, recordBefore.snapshot),
            isRetired: CommitApplier.isRetiredAfter(write, recordBefore.isRetired),
        };

        undoSteps.push(() =>
        {
            entry.record = recordBefore;
        });
    }

    /**
     * Whether an updated object's row is retired once its UPDATE stands:
     * as its write set the soft-delete column — a retirement, a restore,
     * or the object's own change to it — or as it was, when the write left
     * the column alone.
     */
    private static isRetiredAfter(write: ExecutedUpdate["write"], wasRetired: boolean): boolean
    {
        const softDeletePropertyName = write.binding.managedColumns.softDelete;

        if (softDeletePropertyName === null)
        {
            return false;
        }

        const writtenValues: WriteShape = { ...write.changedValues, ...write.managedValues };

        return Object.hasOwn(writtenValues, softDeletePropertyName) ? writtenValues[softDeletePropertyName] !== null : wasRetired;
    }

    /** A removed owner's tracked parts, deleted with its part rows, stop being tracked. */
    private evictRemovedParts(removed: ExecutedPartsDelete, state: UnitOfWorkState, undoSteps: (() => void)[]): void
    {
        for (const removedEntry of removed.write.removedEntries)
        {
            this.evictEntry(removedEntry, state, undoSteps);
        }
    }

    /**
     * A deleted object stops being tracked, so it is new again, and its
     * scope records the deletion with the place its row was deleted
     * from: staged again there on a table whose key the database
     * generates, or given there to a call that reads what was recorded
     * for it, it is refused as `deleted-by-commit`, and through a
     * repository of any other place as an object placed there is. A
     * retired one never comes here: its retirement is an UPDATE, which
     * leaves it tracked, marked retired. A rollback that undoes the
     * deletion tracks the object again, and puts it back in the identity
     * map only when the deletion took it out of there: an object the map
     * had let go of before — after `clear()`, a `chunk()` release, or the
     * rollback of the transaction that first loaded it, with another
     * object read for its row since — stays out, so a later read never
     * hands back the object the request let go of.
     */
    private evictEntry(entry: TrackedObjectEntry, state: UnitOfWorkState, undoSteps: (() => void)[]): void
    {
        const binding = entry.record.binding;
        const normalisedKey = entry.record.key.normalised;

        const wasHeldByTheIdentityMap = state.identityMap.forgetEntry(binding, normalisedKey, entry);

        this.registry.forget(entry.trackedObject);
        state.recordDeletedByCommit(entry.trackedObject, binding);

        undoSteps.push(() =>
        {
            state.withdrawDeletedByCommit(entry.trackedObject);
            this.registry.register(entry);

            if (wasHeldByTheIdentityMap)
            {
                state.identityMap.track(binding, normalisedKey, entry);
            }
        });
    }

    /**
     * Brings an owner's record of the parts it owns up to date once a
     * commit has written the parts it added or removed. The next commit
     * compares the parts the owner holds then with this list to find what
     * to insert and what to delete, so the list must match what is now
     * stored. The owner's one entry is shared by the identity map and the
     * registry, so replacing its record updates both.
     */
    private static refreshOwnedParts(entry: TrackedObjectEntry, ownedChildren: OwnedChildren, undoSteps: (() => void)[]): void
    {
        const recordBefore = entry.record;

        // A record is never changed in place: the entry takes a new one,
        // the same but for the parts it lists.
        entry.record = { ...recordBefore, ownedChildren: ownedChildren };

        // If the transaction this commit ran in rolls back, the parts it
        // added or removed were never stored, so the entry goes back to
        // the record listing the parts the owner had before.
        undoSteps.push(() =>
        {
            entry.record = recordBefore;
        });
    }

    /**
     * Every part listed in either of two readings of an owner's parts, by
     * part name and with no part twice: `held`, the parts its record
     * listed before the commit, and `holdsNow`, the parts it holds now.
     *
     * Used only after a lost COMMIT, when no one knows whether the
     * commit's writes stand, so the owner's record must be right either
     * way:
     *
     * - a part the commit added stays listed, so the next commit treats
     *   it as already owned and does not insert it a second time;
     * - a part the commit removed stays listed too, so the next commit,
     *   finding the owner no longer holds it, deletes it again, which
     *   changes nothing if the first DELETE did land.
     */
    private static unionOf(held: OwnedChildren, holdsNow: OwnedChildren): OwnedChildren
    {
        const union = new Map<string, readonly object[]>();

        // Every part name either reading lists.
        for (const partName of new Set([...held.keys(), ...holdsNow.keys()]))
        {
            // The parts of that name from both readings, each part object
            // once: a Set compares parts by identity and keeps the order
            // they were first seen in.
            union.set(partName, [...new Set([...(held.get(partName) ?? []), ...(holdsNow.get(partName) ?? [])])]);
        }

        return union;
    }
}
