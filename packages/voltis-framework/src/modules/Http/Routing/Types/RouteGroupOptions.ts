import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

export type RouteGroupOptions<Prefix extends string = string> = {
    prefix?: Prefix;
    name?: string;
    domain?: string;
    subdomain?: string;
    middleware?: readonly MiddlewareRouteReference[];
};
