import type { FallbackRouteScope } from "#voltis/modules/Http/Routing/Enums/FallbackRouteScope";

/**
 * Thrown at route registration when a fallback route is registered in
 * a group that has a prefix, a domain or a subdomain. The fallback
 * answers a page request at any path no route matched, so the group's
 * prefix would not narrow it, and a reader of the routes file would
 * take it to answer only under that prefix. A group gives a fallback
 * its middleware and nothing else.
 *
 * Extends `Error` directly (a route-registration mistake, not a domain
 * or HTTP error) and carries a stable `code`; minification-safe via
 * `displayName` and `this.name`.
 */
export class ScopedFallbackRouteError extends Error
{
    public static readonly displayName: string = "ScopedFallbackRouteError";

    public readonly code = "http-scoped-fallback-route" as const;
    public readonly scope: FallbackRouteScope;
    public readonly scopeValue: string;

    public constructor(scope: FallbackRouteScope, scopeValue: string, options?: { cause?: unknown })
    {
        super(
            `A fallback route cannot be registered in a group with a ${scope} ("${scopeValue}"). The fallback `
            + "answers a page request at any path no route matched, so the group would not narrow it. Register it "
            + "in a group that sets only middleware, as in "
            + "router.group({ middleware: [HttpGroup.Web] }, (group) => group.fallback(handler)).",
            options as ErrorOptions | undefined
        );
        this.name = "ScopedFallbackRouteError";
        this.scope = scope;
        this.scopeValue = scopeValue;
    }
}
