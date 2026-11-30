import type { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { MiddlewareIdentity } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

/**
 * One route as the server will answer it, for a check made as the
 * server starts: its method, its path, and every middleware that runs
 * for it. The middleware are the route's built stack and the global
 * ones together, with what the route removed left out, so the list is
 * what runs for a request and never what was only declared.
 */
export type ServedRoute = {
    readonly method: HttpMethod;

    /** The route's path, or a label in its place for the fallback route, which has none. */
    readonly path: string;

    /**
     * What identifies each middleware that runs for the route: its
     * class, or the instance itself for one registered as an object.
     */
    readonly middleware: readonly MiddlewareIdentity[];
};
