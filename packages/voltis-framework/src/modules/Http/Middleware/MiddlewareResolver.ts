import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import type { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    isBoundMiddlewareReference,
    isMiddlewareClass,
    type MiddlewareClass,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

export class MiddlewareResolver
{
    private readonly serviceContainer: ServiceContainer;

    // Middleware construction is always container-mediated: class references resolve
    // through the DIC so constructor-injected dependencies are satisfied, and an
    // unbound zero-dependency class still constructs through the container's own
    // direct-instantiation path — one resolution pipeline, no bare `new` escape hatch.
    public constructor(serviceContainer: ServiceContainer)
    {
        this.serviceContainer = serviceContainer;
    }

    public async resolve(middlewareReference: MiddlewareReference): Promise<MiddlewareContract>
    {
        if (isBoundMiddlewareReference(middlewareReference))
        {
            const instance = await this.instantiateMiddlewareClass(middlewareReference.middlewareClass);
            const boundParams = middlewareReference.params;

            return {
                handle: function(context: Context, next: MiddlewareNext): HttpResponse | Promise<HttpResponse>
                {
                    return (instance as Middleware).handle(context, next, ...boundParams);
                },
            };
        }

        if (isMiddlewareClass(middlewareReference))
        {
            return this.instantiateMiddlewareClass(middlewareReference);
        }

        if (
            typeof middlewareReference !== "object"
            || middlewareReference === null
            || typeof (middlewareReference as unknown as Record<string, unknown>).handle !== "function"
        )
        {
            throw new Error(
                "Middleware must be a class constructor or an object instance with a handle() method."
            );
        }

        return middlewareReference;
    }

    private async instantiateMiddlewareClass(middlewareClass: MiddlewareClass): Promise<MiddlewareContract>
    {
        // MiddlewareClass IS the container's token shape (`ServiceConstructor`), so the
        // reference resolves as-is — constructor-injected dependencies are satisfied by
        // the container, which also direct-constructs unbound zero-dependency classes.
        return this.serviceContainer.resolve(middlewareClass);
    }
}
