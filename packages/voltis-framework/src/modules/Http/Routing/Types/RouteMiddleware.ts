import type {
    MiddlewareIdentity,
    MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareGroupKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

// Pre-compile: before/after hold MiddlewareRouteReference[] which may include group and alias
// keys as branded strings. Post-compile (Router.compile()), the router expands all string keys
// into flat MiddlewareReference[] so MiddlewareStackBuilder always sees concrete references only.
export type RouteMiddlewareDefinition = {
    readonly before: MiddlewareRouteReference[];
    readonly after: MiddlewareRouteReference[];
    readonly excluded: Array<MiddlewareIdentity | MiddlewareGroupKey | MiddlewareAliasKey>;
};

export function createEmptyRouteMiddlewareDefinition(): RouteMiddlewareDefinition
{
    return {
        before: [],
        after: [],
        excluded: [],
    };
}

export function cloneRouteMiddlewareDefinition(
    routeMiddlewareDefinition: RouteMiddlewareDefinition
): RouteMiddlewareDefinition
{
    return {
        before: [...routeMiddlewareDefinition.before],
        after: [...routeMiddlewareDefinition.after],
        excluded: [...routeMiddlewareDefinition.excluded],
    };
}

export function isRouteMiddlewareKey(
    value: MiddlewareRouteReference | MiddlewareIdentity | MiddlewareGroupKey | MiddlewareAliasKey
): value is MiddlewareGroupKey | MiddlewareAliasKey
{
    return typeof value === 'string';
}

// Post-compile cast helper: asserts that a MiddlewareRouteReference is a resolved
// MiddlewareReference. Used by MiddlewareStackBuilder after Router.compile() guarantees
// all string keys have been expanded.
export function asResolvedMiddlewareReference(value: MiddlewareRouteReference): MiddlewareReference
{
    if (typeof value === 'string')
    {
        throw new Error(
            `Unresolved middleware key "${value}" encountered in route middleware stack. ` +
            `Router.compile() must be called before dispatching routes.`
        );
    }

    return value as MiddlewareReference;
}

// Post-compile cast helper for the excluded list: asserts that every entry is a resolved
// MiddlewareIdentity. Parallel guard to asResolvedMiddlewareReference so a string key
// leaking into excluded is caught with a clear error rather than silently failing to match.
export function asResolvedMiddlewareIdentity(
    value: MiddlewareIdentity | MiddlewareGroupKey | MiddlewareAliasKey
): MiddlewareIdentity
{
    if (typeof value === 'string')
    {
        throw new Error(
            `Unresolved middleware key "${value}" encountered in excluded middleware list. ` +
            `Router.compile() must be called before dispatching routes.`
        );
    }

    return value as MiddlewareIdentity;
}
