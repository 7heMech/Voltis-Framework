import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * One request scope's tracked objects, keyed by what each is tracked as,
 * its table and its normalised primary key, so a row read twice in one
 * request comes back as the same object. Holds its objects strongly
 * until the scope ends or `clear()` drops them.
 */
export class IdentityMap
{
    public static readonly displayName: string = "IdentityMap";

    private readonly objectsByMapping: Map<PersistenceMapping, Map<TableDefinition, Map<string, object>>> = new Map();
    private trackedObjectCount: number = 0;

    /** The number of objects held. */
    public get size(): number
    {
        return this.trackedObjectCount;
    }

    /** The object tracked for this key, or `null` when this request holds none. */
    public find(binding: PersistenceBinding, normalisedKey: string): object | null
    {
        return this.objectsByMapping.get(binding.mapping)?.get(binding.table)?.get(normalisedKey) ?? null;
    }

    /**
     * Tracks an object under its key. One key holds one object for the
     * whole scope, so tracking a second object under a key that already
     * holds one is a framework bug, refused loudly: the caller must
     * answer from `find()` first.
     */
    public remember(binding: PersistenceBinding, normalisedKey: string, trackedObject: object): void
    {
        const objectsByKey = this.objectsByKeyFor(binding);
        const heldObject = objectsByKey.get(normalisedKey);

        if (heldObject === trackedObject)
        {
            return;
        }

        if (heldObject !== undefined)
        {
            throw new Error(
                "The identity map already holds another object for this key — one key holds one object per " +
                "request scope, so the caller must answer from find() before tracking."
            );
        }

        objectsByKey.set(normalisedKey, trackedObject);
        this.trackedObjectCount += 1;
    }

    /** Stops tracking the object held for this key, if any. */
    public forget(binding: PersistenceBinding, normalisedKey: string): void
    {
        const objectsByKey = this.objectsByMapping.get(binding.mapping)?.get(binding.table);

        if (objectsByKey?.delete(normalisedKey) === true)
        {
            this.trackedObjectCount -= 1;
        }
    }

    /** Every object held, in no particular order. */
    public *trackedObjects(): IterableIterator<object>
    {
        for (const objectsByTable of this.objectsByMapping.values())
        {
            for (const objectsByKey of objectsByTable.values())
            {
                yield* objectsByKey.values();
            }
        }
    }

    public clear(): void
    {
        this.objectsByMapping.clear();
        this.trackedObjectCount = 0;
    }

    private objectsByKeyFor(binding: PersistenceBinding): Map<string, object>
    {
        let objectsByTable = this.objectsByMapping.get(binding.mapping);

        if (objectsByTable === undefined)
        {
            objectsByTable = new Map();
            this.objectsByMapping.set(binding.mapping, objectsByTable);
        }

        let objectsByKey = objectsByTable.get(binding.table);

        if (objectsByKey === undefined)
        {
            objectsByKey = new Map();
            objectsByTable.set(binding.table, objectsByKey);
        }

        return objectsByKey;
    }
}
