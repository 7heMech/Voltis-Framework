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
};
