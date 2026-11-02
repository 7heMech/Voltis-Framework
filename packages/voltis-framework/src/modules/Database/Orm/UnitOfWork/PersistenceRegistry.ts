import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";

/**
 * What the unit of work knows about every object it has tracked, from
 * any request: held once, by the unit-of-work engine, and keyed weakly,
 * so a record dies with its object. It is what classifies a staged
 * object — new, tracked by this request, or another request's — and
 * holds the snapshot a commit diffs against. It keeps each object's
 * entry, the one the tracking scope's identity map holds too.
 */
export class PersistenceRegistry
{
    public static readonly displayName: string = "PersistenceRegistry";

    private readonly entriesByObject: WeakMap<object, TrackedObjectEntry> = new WeakMap();

    /**
     * The record for an object, or `null` when the unit of work has never
     * tracked it.
     */
    public recordFor(persistedObject: object): PersistenceRecord | null
    {
        return this.entriesByObject.get(persistedObject)?.record ?? null;
    }

    /**
     * The object's entry — the one the tracking scope's identity map
     * holds too — or `null` when the unit of work has never tracked it.
     */
    public entryFor(persistedObject: object): TrackedObjectEntry | null
    {
        return this.entriesByObject.get(persistedObject) ?? null;
    }

    /** Records an object as tracked, replacing any entry it had. */
    public register(entry: TrackedObjectEntry): void
    {
        this.entriesByObject.set(entry.trackedObject, entry);
    }

    /** Forgets an object, which makes it new to the unit of work again. */
    public forget(persistedObject: object): void
    {
        this.entriesByObject.delete(persistedObject);
    }
}
