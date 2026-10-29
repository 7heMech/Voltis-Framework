import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * One request scope's tracked objects, keyed by what each is tracked as,
 * its table and its normalised primary key, so a row read twice in one
 * request comes back as the same object. Each is held as its entry, the
 * one the persistence registry holds, so every object here comes with
 * its record. Holds its entries strongly until the scope ends or
 * `clear()` drops them, unless one leaves sooner: a `chunk()` batch
 * released, an object whose row a commit deleted, one a transaction
 * that rolled back first loaded, one a commit's INSERT displaced by
 * taking its key, and one whose tracking a rollback took back with the
 * INSERT or upsert that tracked it.
 */
export class IdentityMap
{
    public static readonly displayName: string = "IdentityMap";

    private readonly entriesByMapping: Map<PersistenceMapping, Map<TableDefinition, Map<string, TrackedObjectEntry>>> = new Map();
    private trackedObjectCount: number = 0;

    /** The number of objects held. */
    public get size(): number
    {
        return this.trackedObjectCount;
    }

    /** The entry tracked for this key, or `null` when this request holds none. */
    public findEntry(binding: PersistenceBinding, normalisedKey: string): TrackedObjectEntry | null
    {
        return this.entriesByMapping.get(binding.mapping)?.get(binding.table)?.get(normalisedKey) ?? null;
    }

    /**
     * The object tracked for this key: the one held, or — only when none
     * is — the one `createEntry` tracks now, which is then held for the
     * rest of the scope. One key holds one object.
     */
    public objectFor(binding: PersistenceBinding, normalisedKey: string, createEntry: () => TrackedObjectEntry): object
    {
        const entriesByKey = this.entriesByKeyFor(binding);
        const heldEntry = entriesByKey.get(normalisedKey);

        if (heldEntry !== undefined)
        {
            return heldEntry.trackedObject;
        }

        const createdEntry = createEntry();

        entriesByKey.set(normalisedKey, createdEntry);
        this.trackedObjectCount += 1;

        return createdEntry.trackedObject;
    }

    /**
     * Holds `entry` for this key, replacing the entry held for it, which
     * is returned — `null` when there was none. One key holds one
     * object: a row a commit inserted takes its key from an object loaded
     * earlier whose row left the database another way.
     */
    public track(binding: PersistenceBinding, normalisedKey: string, entry: TrackedObjectEntry): TrackedObjectEntry | null
    {
        const entriesByKey = this.entriesByKeyFor(binding);
        const replacedEntry = entriesByKey.get(normalisedKey) ?? null;

        entriesByKey.set(normalisedKey, entry);

        if (replacedEntry === null)
        {
            this.trackedObjectCount += 1;
        }

        return replacedEntry;
    }

    /**
     * Stops tracking `entry` under this key, and only `entry`: an entry
     * another object took the key with since is left alone. Whether the
     * key held `entry`, and so let it go.
     */
    public forgetEntry(binding: PersistenceBinding, normalisedKey: string, entry: TrackedObjectEntry): boolean
    {
        const entriesByKey = this.entriesByMapping.get(binding.mapping)?.get(binding.table);

        if (entriesByKey?.get(normalisedKey) !== entry)
        {
            return false;
        }

        entriesByKey.delete(normalisedKey);
        this.trackedObjectCount -= 1;

        return true;
    }

    /**
     * Stops tracking every entry `shouldForget` picks, under whatever
     * key holds it: a transaction that rolled back lets go of the
     * objects it first loaded, whatever they are tracked as.
     */
    public forgetEntriesWhere(shouldForget: (entry: TrackedObjectEntry) => boolean): void
    {
        for (const entriesByTable of this.entriesByMapping.values())
        {
            for (const entriesByKey of entriesByTable.values())
            {
                for (const [normalisedKey, entry] of entriesByKey)
                {
                    if (shouldForget(entry))
                    {
                        entriesByKey.delete(normalisedKey);
                        this.trackedObjectCount -= 1;
                    }
                }
            }
        }
    }

    /** Stops tracking the object held for this key, if any. */
    public forget(binding: PersistenceBinding, normalisedKey: string): void
    {
        const entriesByKey = this.entriesByMapping.get(binding.mapping)?.get(binding.table);

        if (entriesByKey?.delete(normalisedKey) === true)
        {
            this.trackedObjectCount -= 1;
        }
    }

    /** Every entry held, in no particular order. */
    public *trackedEntries(): IterableIterator<TrackedObjectEntry>
    {
        for (const entriesByTable of this.entriesByMapping.values())
        {
            for (const entriesByKey of entriesByTable.values())
            {
                yield* entriesByKey.values();
            }
        }
    }

    public clear(): void
    {
        this.entriesByMapping.clear();
        this.trackedObjectCount = 0;
    }

    private entriesByKeyFor(binding: PersistenceBinding): Map<string, TrackedObjectEntry>
    {
        let entriesByTable = this.entriesByMapping.get(binding.mapping);

        if (entriesByTable === undefined)
        {
            entriesByTable = new Map();
            this.entriesByMapping.set(binding.mapping, entriesByTable);
        }

        let entriesByKey = entriesByTable.get(binding.table);

        if (entriesByKey === undefined)
        {
            entriesByKey = new Map();
            entriesByTable.set(binding.table, entriesByKey);
        }

        return entriesByKey;
    }
}
