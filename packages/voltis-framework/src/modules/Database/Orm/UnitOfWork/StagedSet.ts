import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { StagedEntry } from "@voltis/modules/Database/Orm/Types/StagedEntry";
import type { StagedOperation } from "@voltis/modules/Database/Orm/Types/StagedOperation";
import type { StagingPersistence } from "@voltis/modules/Database/Orm/Types/StagingPersistence";

/**
 * One request scope's staged writes: each object with what the next
 * commit does to it, in staging order. Every call is synchronous and
 * does no IO; the caller says whether the object is new or tracked,
 * which decides what a removal or a restore means:
 *
 * - `stage` saves an object, and cancels a staged removal; staging a
 *   saved object again keeps it staged as it was, and staging one whose
 *   restore is staged keeps the restore, which saves it too.
 * - `remove` and `hardDelete` turn a tracked object's staged write
 *   into a removal — on a table with the `softDeletes` option, a
 *   retirement and a hard DELETE respectively; a DELETE either way on
 *   any other — and drop a new object's staged save outright, since
 *   nothing of it is stored yet; removing a new, unstaged object does
 *   nothing.
 * - `restore` turns a tracked object's staged write into a restore,
 *   which saves it with its retirement cleared; a new object has
 *   nothing stored to restore, so its staged write stays as it was.
 * - `unstage` takes an object out of the next commit, whatever was
 *   staged for it.
 *
 * An entry keeps its first position when its operation changes, so
 * staging order is the order objects were first staged in.
 */
export class StagedSet
{
    public static readonly displayName: string = "StagedSet";

    private readonly entriesByObject: Map<object, StagedEntry> = new Map();

    /** The number of staged writes. */
    public get size(): number
    {
        return this.entriesByObject.size;
    }

    /** What the next commit does to an object, or `null` when it is not staged. */
    public operationFor(stagedObject: object): StagedOperation | null
    {
        return this.entriesByObject.get(stagedObject)?.operation ?? null;
    }

    /** Where a staged object is written, or `null` when it is not staged. */
    public bindingFor(stagedObject: object): PersistenceBinding | null
    {
        return this.entriesByObject.get(stagedObject)?.binding ?? null;
    }

    /** Every staged entry, in staging order. */
    public entries(): readonly StagedEntry[]
    {
        return [...this.entriesByObject.values()];
    }

    public stage(stagedObject: object, binding: PersistenceBinding): void
    {
        // A fresh entry even when the object's save is already staged, so
        // a commit already running with the earlier entry leaves this one
        // staged, and the next commit writes what changed since. The map
        // keeps the object's first position.
        const operation = this.entriesByObject.get(stagedObject)?.operation === "restore" ? "restore" : "save";

        this.entriesByObject.set(stagedObject, { stagedObject, binding, operation: operation });
    }

    public remove(stagedObject: object, binding: PersistenceBinding, persistence: StagingPersistence): void
    {
        this.stageRemoval(stagedObject, binding, persistence, "remove");
    }

    public hardDelete(stagedObject: object, binding: PersistenceBinding, persistence: StagingPersistence): void
    {
        this.stageRemoval(stagedObject, binding, persistence, "hard-delete");
    }

    public restore(stagedObject: object, binding: PersistenceBinding, persistence: StagingPersistence): void
    {
        // Nothing of a new object is stored, so there is nothing to
        // restore: whatever is staged for it stays.
        if (persistence === "tracked")
        {
            this.entriesByObject.set(stagedObject, { stagedObject, binding, operation: "restore" });
        }
    }

    /**
     * Removes the entries a commit took, once it is done with them, so
     * the next commit does not write them again. An object staged again
     * while the commit ran holds a fresh entry, so it stays staged and
     * the next commit writes its later changes.
     */
    public clearCommitted(committedEntries: readonly StagedEntry[]): void
    {
        for (const committedEntry of committedEntries)
        {
            if (this.entriesByObject.get(committedEntry.stagedObject) === committedEntry)
            {
                this.entriesByObject.delete(committedEntry.stagedObject);
            }
        }
    }

    public unstage(stagedObject: object): void
    {
        this.entriesByObject.delete(stagedObject);
    }

    public clear(): void
    {
        this.entriesByObject.clear();
    }

    private stageRemoval(
        stagedObject: object,
        binding: PersistenceBinding,
        persistence: StagingPersistence,
        operation: "remove" | "hard-delete"
    ): void
    {
        if (persistence === "new")
        {
            // Nothing of a new object is stored, so removing it only
            // takes back a staged insert.
            this.entriesByObject.delete(stagedObject);
            return;
        }

        if (this.entriesByObject.get(stagedObject)?.operation === operation)
        {
            return;
        }

        this.entriesByObject.set(stagedObject, { stagedObject, binding, operation: operation });
    }
}
