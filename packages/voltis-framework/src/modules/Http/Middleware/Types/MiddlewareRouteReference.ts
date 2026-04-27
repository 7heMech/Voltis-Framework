import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareGroupKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";

// A route middleware reference is everything that can be placed at a route or group
// registration site — a direct middleware class/instance, a named group key, or a
// named alias key. Group and alias keys are resolved to flat MiddlewareReference[]
// during Router.compile(). After compilation, only MiddlewareReference values remain.
export type MiddlewareRouteReference = MiddlewareReference | MiddlewareGroupKey | MiddlewareAliasKey;

export function isMiddlewareRouteKey(
    value: MiddlewareRouteReference
): value is MiddlewareGroupKey | MiddlewareAliasKey
{
    return typeof value === 'string';
}
