import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";

/**
 * What the unit of work knows about every object it has tracked, from
 * any request: held once, by the unit-of-work engine, and keyed weakly,
 * so a record dies with its object. It is what classifies a staged
 * object — new, tracked by this request, or another request's — and
 * holds the snapshot a commit diffs against.
 */
export class PersistenceRegistry
{
    public static readonly displayName: string = "PersistenceRegistry";

    private readonly recordsByObject: WeakMap<object, PersistenceRecord> = new WeakMap();

    /**
     * The record for an object, or `null` when the unit of work has never
     * tracked it.
     */
    public recordFor(persistedObject: object): PersistenceRecord | null
    {
        return this.recordsByObject.get(persistedObject) ?? null;
    }

    /** Records an object as tracked, replacing any record it had. */
    public register(persistedObject: object, record: PersistenceRecord): void
    {
        this.recordsByObject.set(persistedObject, record);
    }

    /** Forgets an object, which makes it new to the unit of work again. */
    public forget(persistedObject: object): void
    {
        this.recordsByObject.delete(persistedObject);
    }
}
