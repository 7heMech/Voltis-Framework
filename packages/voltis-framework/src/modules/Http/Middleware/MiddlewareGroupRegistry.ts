import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";
import type { MiddlewareGroupKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";

export class MiddlewareGroupRegistry
{
    private readonly groups: Map<string, MiddlewareRouteReference[]> = new Map();
    private readonly groupSources: Map<string, string> = new Map();

    public register(
        key: MiddlewareGroupKey,
        middlewareReferences: MiddlewareRouteReference[],
        source: string
    ): void
    {
        if (this.groups.has(key))
        {
            const existingSource = this.groupSources.get(key)!;

            throw new Error(
                `Middleware group "${key}" has already been registered and cannot be registered again.\n` +
                `  First registered in:     ${existingSource}\n` +
                `  Duplicate registered in: ${source}`
            );
        }

        this.groups.set(key, middlewareReferences);
        this.groupSources.set(key, source);
    }

    public has(key: string): boolean
    {
        return this.groups.has(key);
    }

    public get(key: string): MiddlewareRouteReference[] | undefined
    {
        return this.groups.get(key);
    }
}
