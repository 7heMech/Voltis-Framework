import type { Context } from "@voltis/modules/Http/Context";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { ControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";
import type { RouteParamValues } from "@voltis/modules/Http/Routing/Types/RoutePathParams";

export type RouteContext<RouteParams extends object = RouteParamValues> = Omit<Context, "request"> & {
    readonly request: HttpRequest<RouteParams>;
};

/**
 * Handler signature for plain-function routes.
 *
 * Every request has exactly one response object — `context.response` — and every
 * handler must return that instance. No other return shape is valid: returning a
 * fresh `HttpResponse`, returning a plain object, or forgetting to return entirely
 * all result in a loud error (compile-time where possible, runtime otherwise).
 *
 * The idiomatic form is a single `return` off a `context.response.*` chain:
 *
 *     router.get("/users", (context) => {
 *         return context.response.json({ users: [] });
 *     });
 *
 * For actions with no response body, use `empty()` (or its `noContent()` alias):
 *
 *     router.delete("/users/:id", (context) => {
 *         await deleteUser(context.request.params.id);
 *         return context.response.empty();           // 204 No Content (default)
 *         // or: return context.response.noContent(); // reads more semantic
 *         // or: return context.response.empty(200);  // 200 with no body
 *     });
 *
 * ### Why `context.response` only?
 *
 * Framework-level middleware that decorates responses on the way out of the onion
 * — CORS headers, response timing, tracing, compression — writes to
 * `context.response`. Pinning handler returns to that single instance guarantees
 * every decorator lands on the final response, and eliminates the entire class of
 * bugs where mutations committed without being returned silently disappear (or,
 * worse, silently overwrite each other).
 *
 * If you need to build a response from external data (wrapping an upstream `fetch`,
 * serving a cached payload), copy the data onto `context.response`:
 *
 *     return context.response
 *         .setStatus(upstream.status)
 *         .setBody(await upstream.text());
 */
export type RoutePlainHandler<RouteParams extends object = RouteParamValues> = (
    context: RouteContext<RouteParams>
) => HttpResponse | Promise<HttpResponse>;

export type RouteHandler<RouteParams extends object = RouteParamValues> =
    | RoutePlainHandler<RouteParams>
    | ControllerActionReference;
