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
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";

export class MiddlewareResolver
{
    private readonly serviceContainer: ServiceContainer | null;

    // The service container is optional. When provided, middleware class instances are
    // resolved through the DIC so constructor-injected dependencies are automatically
    // satisfied. When null (the Router's pre-compile phase, and tests that exercise
    // dependency-free middleware), only zero-parameter classes may be constructed —
    // a dependency-declaring class fails loud instead of being silently built with
    // every dependency undefined.
    public constructor(serviceContainer: ServiceContainer | null = null)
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
        if (this.serviceContainer !== null)
        {
            // Resolve through the DIC so constructor-injected dependencies are satisfied.
            // MiddlewareClass shares ServiceConstructor's container-constructible shape,
            // so the reference is a valid resolution token as-is.
            return this.serviceContainer.resolve(middlewareClass);
        }

        // Without a container, only a zero-parameter class can be constructed
        // correctly. `Function.length` counts declared parameters (defaulted ones
        // excluded — those construct fine with no arguments), so a dependency-
        // declaring class is rejected here with a wiring error rather than being
        // silently built with every dependency undefined and left to break on its
        // first request.
        if (middlewareClass.length > 0)
        {
            throw new Error(
                `Middleware '${readConstructorName(middlewareClass)}' declares constructor parameters, ` +
                "but this resolver has no service container to satisfy them. Wire the resolver with the " +
                "service container (the HTTP kernel and a compiled Router do this automatically) instead " +
                "of constructing the middleware bare."
            );
        }

        return new middlewareClass();
    }
}
