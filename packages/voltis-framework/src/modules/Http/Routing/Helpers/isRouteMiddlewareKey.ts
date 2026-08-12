import type { MiddlewareIdentity } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareGroupKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

/**
 * Narrows a route middleware entry to the branded string keys — group and
 * alias — that `Router.compile()` still has to expand. Concrete references
 * (classes and bound instances) are never strings, which is what makes the
 * `typeof` check a sound discriminator.
 */
export function isRouteMiddlewareKey(
    value: MiddlewareRouteReference | MiddlewareIdentity | MiddlewareGroupKey | MiddlewareAliasKey
): value is MiddlewareGroupKey | MiddlewareAliasKey
{
    return typeof value === "string";
}
