import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import type { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    isBoundMiddlewareReference,
    isMiddlewareClass,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

export class MiddlewareResolver
{
    public resolve(middlewareReference: MiddlewareReference): MiddlewareContract
    {
        if (isBoundMiddlewareReference(middlewareReference))
        {
            const instance = new middlewareReference.middlewareClass() as Middleware;
            const boundParams = middlewareReference.params;

            return {
                handle: function(context: Context, next: MiddlewareNext): HttpResponse | Promise<HttpResponse>
                {
                    return instance.handle(context, next, ...boundParams);
                },
            };
        }

        if (isMiddlewareClass(middlewareReference))
        {
            return new middlewareReference();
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
}
