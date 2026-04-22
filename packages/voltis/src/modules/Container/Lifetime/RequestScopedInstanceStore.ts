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
