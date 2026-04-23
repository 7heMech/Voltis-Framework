import type {
    MiddlewareIdentity,
    MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

export type RouteMiddlewareDefinition = {
    readonly before: MiddlewareReference[];
    readonly after: MiddlewareReference[];
    readonly excluded: MiddlewareIdentity[];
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
