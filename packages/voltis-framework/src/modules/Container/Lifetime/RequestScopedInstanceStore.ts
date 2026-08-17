export class RequestScopedInstanceStore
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
        this.assertNotDisposed();

        if (this.instancesByKey.has(resolutionKey))
        {
            return this.instancesByKey.get(resolutionKey);
        }

        return undefined;
    }

    public has(resolutionKey: string): boolean
    {
        this.assertNotDisposed();
        return this.instancesByKey.has(resolutionKey);
    }

    public set(resolutionKey: string, instance: unknown): void
    {
        this.assertNotDisposed();
        this.instancesByKey.set(resolutionKey, instance);
    }

    /**
     * Whether {@link dispose} has run. Read by the request-scope layer to
     * distinguish an ended scope (the handler already returned) from a
     * missing one, so each failure surfaces with its own explanation.
     */
    public get isDisposed(): boolean
    {
        return this.disposed;
    }

    public dispose(): void
    {
        this.instancesByKey.clear();
        this.disposed = true;
    }

    private assertNotDisposed(): void
    {
        if (!this.disposed)
        {
            return;
        }

        throw new Error("Cannot use a request-scoped instance store after it has been disposed.");
    }
}
