import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";

// A middleware class reference is any class whose instances implement the middleware
// contract — including middleware with typed constructor dependencies, which the
// service container satisfies at resolution time. The `never[]` rest parameter accepts
// every constructor shape by contravariance while still permitting only a zero-argument
// `new` through this type: exactly the call the container-less resolver fallback makes,
// so dependency-requiring middleware must be resolved through the container.
export type MiddlewareClass<MiddlewareType extends MiddlewareContract = MiddlewareContract> =
    new (...args: never[]) => MiddlewareType;

// A bound middleware reference pairs a class constructor with a frozen set of
// per-call params. Created by Middleware.with(...params) and resolved at dispatch
// time by MiddlewareResolver into a MiddlewareContract wrapper that spreads the
// params into handle(context, next, ...params).
export type BoundMiddlewareReference<
    MiddlewareType extends MiddlewareContract = MiddlewareContract
> = {
    readonly middlewareClass: MiddlewareClass<MiddlewareType>;
    readonly params: readonly unknown[];
};

export type MiddlewareReference = MiddlewareClass | MiddlewareContract | BoundMiddlewareReference;
export type MiddlewareIdentity = MiddlewareClass | MiddlewareContract;

export function isMiddlewareClass(middlewareReference: MiddlewareReference): middlewareReference is MiddlewareClass
{
    return typeof middlewareReference === "function";
}

export function isBoundMiddlewareReference(
    middlewareReference: MiddlewareReference
): middlewareReference is BoundMiddlewareReference
{
    return (
        typeof middlewareReference === "object" &&
        middlewareReference !== null &&
        "middlewareClass" in middlewareReference &&
        "params" in middlewareReference
    );
}

// Resolve middleware to a stable identity for duplicate detection and exclusions.
// Class references and class instances match by class. Bound references (from with())
// match by their underlying class so withoutMiddleware(ThrottleMiddleware) correctly
// excludes ThrottleMiddleware.with(60, '1m') and vice versa. Plain object middleware
// matches by object instance so unrelated object literals do not collapse to Object.
export function resolveMiddlewareIdentity(
    middlewareReference: MiddlewareReference
): MiddlewareIdentity
{
    if (isMiddlewareClass(middlewareReference))
    {
        return middlewareReference;
    }

    if (isBoundMiddlewareReference(middlewareReference))
    {
        return middlewareReference.middlewareClass;
    }

    const middlewareConstructor = middlewareReference.constructor;

    if (typeof middlewareConstructor === "function" && middlewareConstructor !== Object)
    {
        return middlewareConstructor as MiddlewareClass;
    }

    return middlewareReference;
}
