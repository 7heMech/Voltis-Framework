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
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

export class MiddlewareResolver
{
    private readonly serviceContainer: ServiceContainer | null;

    // The service container is optional. When provided, middleware class instances are
    // resolved through the DIC so constructor-injected dependencies are automatically
    // satisfied. When null (e.g. in tests or before the container exists), middleware
    // is instantiated directly with new() — the same behaviour as before this feature.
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
            // The two-step cast is intentional: MiddlewareClass narrows constructor
            // arguments to `never[]` (nothing may be passed through it), while
            // ServiceConstructor keeps `any[]` (the container dispatches metadata-resolved
            // arguments at runtime) — parameter shapes too far apart for a direct assertion.
            return this.serviceContainer.resolve(
                middlewareClass as unknown as ServiceConstructor<MiddlewareContract>
            );
        }

        return new middlewareClass();
    }
}
