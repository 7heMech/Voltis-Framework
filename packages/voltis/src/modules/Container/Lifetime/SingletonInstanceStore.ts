export class SingletonInstanceStore
{
    private readonly instancesByKey: Map<string, unknown>;

    public constructor()
    {
        this.instancesByKey = new Map();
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

    public set(resolutionKey: string, instance: unknown): void
    {
        this.instancesByKey.set(resolutionKey, instance);
    }
}
