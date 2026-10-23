/** How many forced collections a probe makes, and how far apart. */
type GarbageCollectionProbeOptions = {
    readonly attempts?: number;
    readonly intervalMs?: number;
};

/**
 * Whether an object can be garbage-collected, for a test proving that
 * nothing keeps it once its owner has let it go. The test holds the
 * object only through a `WeakRef`, and the probe forces full
 * collections, each on a fresh turn of the event loop, until the target
 * is gone or the attempts run out.
 *
 * Bun's collector scans the stack conservatively, so a pointer left in a
 * live frame's unused slot or register can keep an object alive for a
 * collection or more, though nothing references it. Each attempt
 * therefore waits for a new turn, whose stack holds little but the
 * event loop's own frames, and reads the `WeakRef` in a frame of its
 * own, so the read leaves no pointer to the target behind in its
 * caller. A target still there after every attempt is held by something
 * that outlived all of them.
 */
export class GarbageCollectionProbe
{
    public static readonly displayName: string = "GarbageCollectionProbe";

    private static readonly DEFAULT_ATTEMPTS: number = 50;
    private static readonly DEFAULT_INTERVAL_MS: number = 5;

    /**
     * Whether the target was collected within the attempts, a full
     * collection forced on each: `true` at the first that finds it gone,
     * `false` once every one has found it still held.
     */
    public static async collects(reference: WeakRef<object>, options: GarbageCollectionProbeOptions = {}): Promise<boolean>
    {
        const attempts = options.attempts ?? GarbageCollectionProbe.DEFAULT_ATTEMPTS;
        const intervalMs = options.intervalMs ?? GarbageCollectionProbe.DEFAULT_INTERVAL_MS;

        for (let attempt = 0; attempt < attempts; attempt += 1)
        {
            await GarbageCollectionProbe.nextTurn(intervalMs);
            Bun.gc(true);

            if (GarbageCollectionProbe.isCollected(reference))
            {
                return true;
            }
        }

        return false;
    }

    /** Read in a frame of its own, which is gone once it returns, with whatever pointer the read left. */
    private static isCollected(reference: WeakRef<object>): boolean
    {
        return reference.deref() === undefined;
    }

    private static nextTurn(milliseconds: number): Promise<void>
    {
        return new Promise((resolve) => setTimeout(resolve, milliseconds));
    }
}
