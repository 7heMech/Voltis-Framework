import { MiddlewareAliasRegistry } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import type { MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

// Short-lived per-module wrapper around MiddlewareAliasRegistry.
// Created fresh for each module in ModuleRegistrar.registerMiddlewareGroups()
// with the current module's source file path pre-seeded so collision errors
// can name both conflicting sources without the module knowing its own path.
export class MiddlewareAliasRegistrar
{
    private readonly registry: MiddlewareAliasRegistry;
    private readonly sourceFilePath: string;

    public constructor(registry: MiddlewareAliasRegistry, sourceFilePath: string)
    {
        this.registry = registry;
        this.sourceFilePath = sourceFilePath;
    }

    public add(key: MiddlewareAliasKey, middlewareReference: MiddlewareReference): this
    {
        this.registry.register(key, middlewareReference, this.sourceFilePath);
        return this;
    }
}
