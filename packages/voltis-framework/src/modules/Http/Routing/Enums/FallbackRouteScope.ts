/**
 * What a route group can narrow its routes by. A fallback route answers
 * page requests at every path, so a group that narrows by any of these
 * cannot register one.
 */
export const FallbackRouteScope = {
    PREFIX: "prefix",
    DOMAIN: "domain",
    SUBDOMAIN: "subdomain",
} as const;

export type FallbackRouteScope = (typeof FallbackRouteScope)[keyof typeof FallbackRouteScope];
