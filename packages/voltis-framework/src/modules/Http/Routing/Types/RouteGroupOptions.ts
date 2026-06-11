import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

export type RouteGroupOptions<Prefix extends string = string> = {
    prefix?: Prefix;
    name?: string;
    domain?: string;
    subdomain?: string;
    middleware?: readonly MiddlewareRouteReference[];
    /**
     * Media types every route in this group declares it can produce. Inherited
     * by child routes and accumulated down nested groups (like `middleware`).
     */
    produces?: readonly string[];
    /**
     * Request-body size limit in bytes for every route in this group,
     * overriding the global `http.maxBodySize`. Closest-wins inheritance
     * (like `domain`): a nested group's option or a route's own
     * `.maxBodySize(...)` overrides it again.
     */
    maxBodySize?: number;
};
