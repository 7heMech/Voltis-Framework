import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";

// A middleware class reference is any class that can be constructed with no arguments
// and produces an object implementing the middleware contract.
export type MiddlewareClass<MiddlewareType extends MiddlewareContract = MiddlewareContract> = new () => MiddlewareType;

export type MiddlewareReference = MiddlewareClass | MiddlewareContract;
export type MiddlewareIdentity = MiddlewareClass | MiddlewareContract;

export function isMiddlewareClass(middlewareReference: MiddlewareReference): middlewareReference is MiddlewareClass
{
    return typeof middlewareReference === "function";
}

// Resolve middleware to a stable identity for duplicate detection and exclusions.
// Class references and class instances match by class, while plain object middleware
// matches by object instance so unrelated object literals do not collapse to Object.
export function resolveMiddlewareIdentity(
    middlewareReference: MiddlewareReference
): MiddlewareIdentity
{
    if (isMiddlewareClass(middlewareReference))
    {
        return middlewareReference;
    }

    const middlewareConstructor = middlewareReference.constructor;

    if (typeof middlewareConstructor === "function" && middlewareConstructor !== Object)
    {
        return middlewareConstructor as MiddlewareClass;
    }

    return middlewareReference;
}

export function resolveMiddlewareClass(
    middlewareReference: MiddlewareReference
): MiddlewareClass
{
    const middlewareIdentity = resolveMiddlewareIdentity(middlewareReference);

    if (isMiddlewareClass(middlewareIdentity))
    {
        return middlewareIdentity;
    }

    throw new Error(
        "Middleware class resolution requires a class constructor or a class-based middleware instance."
    );
}
