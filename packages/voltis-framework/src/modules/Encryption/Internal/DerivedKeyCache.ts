/**
 * Bounded LRU cache for HKDF-derived keys. Owned exclusively by
 * `KeyManager` — every key the cache holds is the output of an
 * HKDF derivation that's deterministic for a given
 * `(kid, purpose, length)` triple, so caching trades a small bounded
 * amount of memory for skipping the HKDF cost on repeat calls.
 *
 * Bounded so that pathological "every-message-is-a-new-purpose"
 * patterns don't grow the cache without limit. The capacity is
 * chosen by `KeyManager`; reasonable real-world usage holds a
 * handful of purposes.
 *
 * Lives under `Internal/` because it's a framework implementation
 * detail: the LRU eviction semantics are correct for HKDF-derived
 * key caching (where eviction just costs one re-derivation) but
 * would be wrong for many other call sites, so surfacing it as a
 * public utility would invite misuse.
 *
 * Uses a plain `Map` for storage. Maps in modern JavaScript
 * preserve insertion order, so eviction of the least-recently-used
 * entry is just deleting the first key in iteration order. On a
 * `get` hit, the entry is re-inserted at the end to mark it as
 * most-recently-used.
 *
 * Bun runs JS on a single thread so no locking is needed.
 */
export class DerivedKeyCache
{
    public static readonly displayName: string = "DerivedKeyCache";

    private readonly capacity: number;
    private readonly entries: Map<string, Buffer>;

    public constructor(capacity: number)
    {
        if (Number.isInteger(capacity) === false || capacity < 1)
        {
            throw new RangeError(`DerivedKeyCache: capacity must be a positive integer, got ${capacity}`);
        }

        this.capacity = capacity;
        this.entries = new Map<string, Buffer>();
    }

    public get(key: string): Buffer | undefined
    {
        const value = this.entries.get(key);
        if (value === undefined)
        {
            return undefined;
        }
        // Re-insert at the end to mark as most-recently-used.
        this.entries.delete(key);
        this.entries.set(key, value);

        return value;
    }

    public set(key: string, value: Buffer): void
    {
        if (this.entries.has(key) === true)
        {
            this.entries.delete(key);
        }
        
        this.entries.set(key, value);

        if (this.entries.size > this.capacity)
        {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey !== undefined)
            {
                this.entries.delete(oldestKey);
            }
        }
    }
}
