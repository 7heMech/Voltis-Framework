import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { ExecutedWrite } from "@voltis/modules/Database/Orm/Types/ExecutedWrite";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import type { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import { log } from "@voltis/modules/Logging/Helpers/log";

/** A plan with writes, the only kind there is anything to apply for. */
type WritesCommitPlan = Extract<CommitPlan, { readonly outcome: "writes" }>;

type ExecutedInsert = Extract<ExecutedWrite, { readonly operation: "insert" }>;
type ExecutedUpdate = Extract<ExecutedWrite, { readonly operation: "update" }>;
type ExecutedDelete = Extract<ExecutedWrite, { readonly operation: "delete" }>;

/**
 * Applies a commit whose writes stand to the objects in memory. A new
 * object takes what its INSERT returned and is tracked under its key,
 * with the row as stored as its snapshot; an updated object's snapshot
 * becomes the write shape that was written; a removed object stops
 * being tracked, so it is new again; and the entries the commit took
 * leave the staged set. A change made to an object while its commit
 * ran is never undone: the snapshot is what the database holds, so the
 * next commit writes it.
 *
 * Every change to the objects and their tracking is undone through the
 * journal if a rollback later undoes the writes. The staged set is never
 * restored: a retried attempt stages again.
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
                    CommitApplier.refreshSnapshot(executedWrite, undoSteps);
                    break;
                case "delete":
                    this.evictRemoved(executedWrite, state, undoSteps);
                    break;
            }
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
     * stood. Every entry the commit took leaves the staged set, so a
     * retried `commit()` writes nothing twice.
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

        const appliedRow = binding.applyInsertedRow(insertedObject, inserted.storedRow, inserted.write.values);

        undoSteps.push(appliedRow.undo);

        const insertedEntry: TrackedObjectEntry = {
            trackedObject: insertedObject,
            record: {
                owner: state,
                binding: binding,
                key: key,
                snapshot: WriteShapeSnapshot.capture(appliedRow.storedWriteShape),
            },
        };
        const replacedEntry = state.identityMap.track(binding, key.normalised, insertedEntry);

        this.registry.register(insertedEntry);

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

            if (replacedEntry !== null)
            {
                state.identityMap.track(binding, key.normalised, replacedEntry);
                this.registry.register(replacedEntry);
            }
        });
    }

    /**
     * An updated object's snapshot becomes what was written, assigned on
     * its one entry, which the identity map and the registry share.
     */
    private static refreshSnapshot(updated: ExecutedUpdate, undoSteps: (() => void)[]): void
    {
        const entry = updated.write.entry;
        const recordBefore = entry.record;

        entry.record = { ...recordBefore, snapshot: updated.write.writeShape };

        undoSteps.push(() =>
        {
            entry.record = recordBefore;
        });
    }

    private evictRemoved(removed: ExecutedDelete, state: UnitOfWorkState, undoSteps: (() => void)[]): void
    {
        const entry = removed.write.entry;
        const binding = removed.write.binding;
        const normalisedKey = entry.record.key.normalised;

        // TODO: a removal from a soft-delete table keeps the object
        // tracked and marks it retired — lands with the repository
        // features.
        state.identityMap.forgetEntry(binding, normalisedKey, entry);
        this.registry.forget(entry.trackedObject);

        undoSteps.push(() =>
        {
            this.registry.register(entry);
            state.identityMap.track(binding, normalisedKey, entry);
        });
    }
}
