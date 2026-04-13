import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";

// A middleware class reference is any class that can be constructed with no arguments
// and produces an object implementing the middleware contract.
export type MiddlewareClass<MiddlewareType extends MiddlewareContract = MiddlewareContract> = new () => MiddlewareType;

export type MiddlewareReference = MiddlewareClass | MiddlewareContract;

export function isMiddlewareClass(middlewareReference: MiddlewareReference): middlewareReference is MiddlewareClass
{
    return typeof middlewareReference === "function";
}

export function resolveMiddlewareClass(
    middlewareReference: MiddlewareReference
): MiddlewareClass
{
    if (isMiddlewareClass(middlewareReference))
    {
        return middlewareReference;
    }

    return middlewareReference.constructor as MiddlewareClass;
}
