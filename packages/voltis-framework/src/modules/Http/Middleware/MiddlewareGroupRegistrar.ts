import { MiddlewareGroupRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { MiddlewareAliasRegistry } from "#voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import type { MiddlewareGroupKey } from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareRouteReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

// Short-lived per-module wrapper around MiddlewareGroupRegistry.
// Created fresh for each module in ModuleRegistrar.registerMiddlewareGroups()
// with the current module's source file path pre-seeded so collision errors
// can name both conflicting sources without the module knowing its own path.
export class MiddlewareGroupRegistrar
{
    private readonly registry: MiddlewareGroupRegistry;
    private readonly aliasRegistry: MiddlewareAliasRegistry;
    private readonly sourceFilePath: string;

    public constructor(
        registry: MiddlewareGroupRegistry,
        aliasRegistry: MiddlewareAliasRegistry,
        sourceFilePath: string
    )
    {
        this.registry = registry;
        this.aliasRegistry = aliasRegistry;
        this.sourceFilePath = sourceFilePath;
    }

    public add(key: MiddlewareGroupKey, middlewareReferences: MiddlewareRouteReference[]): this
    {
        if (this.aliasRegistry.has(key))
        {
            throw new Error(
                `Middleware group key "${key}" conflicts with an already-registered alias key of the same name.\n` +
                `  Group registered in: ${this.sourceFilePath}\n` +
                `  Group and alias keys must be unique across both registries because they are both plain strings at runtime.`
            );
        }

        this.registry.register(key, middlewareReferences, this.sourceFilePath);
        return this;
    }
}
