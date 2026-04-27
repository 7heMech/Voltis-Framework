import { MiddlewareAliasRegistry } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import { MiddlewareGroupRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import type { MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

// Short-lived per-module wrapper around MiddlewareAliasRegistry.
// Created fresh for each module in ModuleRegistrar.registerMiddlewareGroups()
// with the current module's source file path pre-seeded so collision errors
// can name both conflicting sources without the module knowing its own path.
export class MiddlewareAliasRegistrar
{
    private readonly registry: MiddlewareAliasRegistry;
    private readonly groupRegistry: MiddlewareGroupRegistry;
    private readonly sourceFilePath: string;

    public constructor(
        registry: MiddlewareAliasRegistry,
        groupRegistry: MiddlewareGroupRegistry,
        sourceFilePath: string
    )
    {
        this.registry = registry;
        this.groupRegistry = groupRegistry;
        this.sourceFilePath = sourceFilePath;
    }

    public add(key: MiddlewareAliasKey, middlewareReference: MiddlewareReference): this
    {
        if (this.groupRegistry.has(key))
        {
            throw new Error(
                `Middleware alias key "${key}" conflicts with an already-registered group key of the same name.\n` +
                `  Alias registered in: ${this.sourceFilePath}\n` +
                `  Group and alias keys must be unique across both registries because they are both plain strings at runtime.`
            );
        }

        this.registry.register(key, middlewareReference, this.sourceFilePath);
        return this;
    }
}
