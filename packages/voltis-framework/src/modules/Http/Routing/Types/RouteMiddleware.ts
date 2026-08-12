import type { MiddlewareIdentity } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareGroupKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

/**
 * The per-route middleware metadata holder.
 *
 * Pre-compile, `before` / `after` hold `MiddlewareRouteReference[]`, which
 * may include group and alias keys as branded strings. Post-compile
 * (`Router.compile()`), the router expands every string key into flat
 * `MiddlewareReference[]`, so `MiddlewareStackBuilder` only ever sees
 * concrete references. Constructed and cloned via the `Helpers/` factories
 * so group inheritance never shares one holder between routes.
 */
export type RouteMiddlewareDefinition = {
    readonly before: MiddlewareRouteReference[];
    readonly after: MiddlewareRouteReference[];
    readonly excluded: Array<MiddlewareIdentity | MiddlewareGroupKey | MiddlewareAliasKey>;
};
