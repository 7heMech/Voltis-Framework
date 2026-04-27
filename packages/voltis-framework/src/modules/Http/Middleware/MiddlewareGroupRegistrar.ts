import { MiddlewareGroupRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import type { MiddlewareGroupKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

// Short-lived per-module wrapper around MiddlewareGroupRegistry.
// Created fresh for each module in ModuleRegistrar.registerMiddlewareGroups()
// with the current module's source file path pre-seeded so collision errors
// can name both conflicting sources without the module knowing its own path.
export class MiddlewareGroupRegistrar
{
    private readonly registry: MiddlewareGroupRegistry;
    private readonly sourceFilePath: string;

    public constructor(registry: MiddlewareGroupRegistry, sourceFilePath: string)
    {
        this.registry = registry;
        this.sourceFilePath = sourceFilePath;
    }

    public add(key: MiddlewareGroupKey, middlewareReferences: MiddlewareRouteReference[]): this
    {
        this.registry.register(key, middlewareReferences, this.sourceFilePath);
        return this;
    }
}
