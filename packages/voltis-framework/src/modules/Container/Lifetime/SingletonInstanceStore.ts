export class SingletonInstanceStore
{
    private readonly instancesByKey: Map<string, unknown>;
    private disposed: boolean;

    public constructor()
    {
        this.instancesByKey = new Map();
        this.disposed = false;
    }

    public get(resolutionKey: string): unknown
    {
        if (this.instancesByKey.has(resolutionKey))
        {
            return this.instancesByKey.get(resolutionKey);
        }

        return undefined;
    }

    public has(resolutionKey: string): boolean
    {
        return this.instancesByKey.has(resolutionKey);
    }

    /**
     * Cache a resolved singleton. After {@link dispose} the write is a
     * deliberate discard: a resolution already in flight when the container
     * was disposed is allowed to settle and hand its caller the instance,
     * but it must never resurrect the cache the dispose phase released —
     * the instance stays uncached and becomes collectable with its caller.
     */
    public set(resolutionKey: string, instance: unknown): void
    {
        if (this.disposed === true)
        {
            return;
        }

        this.instancesByKey.set(resolutionKey, instance);
    }

    /**
     * Release every cached instance and refuse all future writes — the
     * container-dispose phase of graceful shutdown. Reads stay honest
     * rather than throwing (they see an empty store); the container's own
     * `ContainerDisposedError` guard is the fail-loud layer for post-dispose
     * use. Idempotent.
     */
    public dispose(): void
    {
        this.disposed = true;
        this.instancesByKey.clear();
    }
}
