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
 * A handler produces its response in one of two shapes:
 *
 * 1. **Return an `HttpResponse`** (recommended). Every response method on
 *    `context.response` returns `this`, so `return context.response.json(...)` is the
 *    idiomatic form. TypeScript verifies every code path of a `Promise<HttpResponse>`
 *    handler actually returns a response — "forgot to return" becomes a compile error
 *    rather than a silent empty-200 at runtime.
 *
 * 2. **Return nothing (`void`)** when the handler genuinely has no response body to
 *    produce (fire-and-forget background triggers, webhooks that acknowledge with a
 *    bare 200, etc.). The framework synthesises a fresh empty `HttpResponse` for you.
 *
 * ### `context.response` mutations are NOT used as a fallback
 *
 * Crucially, when the handler returns `void`, the framework does **not** forward
 * ambient mutations on `context.response` into the final response. A handler that
 * mutates `context.response` and forgets to return silently drops those mutations —
 * the returned response is always a fresh empty `HttpResponse`. This is deliberate:
 * the "mutate-and-forget-return" anti-pattern is the single easiest way to silently
 * ship an empty response when you meant to ship a JSON payload, so the framework
 * refuses to silently patch it up.
 *
 * If you want to produce a response, you must return one:
 *
 *     // ✅ returns the mutated response
 *     return context.response.json({ ... });
 *
 *     // ❌ compile error — Promise<HttpResponse> must return
 *     // public async show(context: Context): Promise<HttpResponse> {
 *     //     context.response.json({ ... });
 *     // }
 *
 * Returning anything that is neither an `HttpResponse` nor `void` is a type error at
 * the route registration site, and the runtime invoker throws if something slips
 * through via an `any`/`unknown` cast.
 */
export type RoutePlainHandler<RouteParams extends object = RouteParamValues> = (
    context: RouteContext<RouteParams>
) => HttpResponse | void | Promise<HttpResponse | void>;

export type RouteHandler<RouteParams extends object = RouteParamValues> =
    | RoutePlainHandler<RouteParams>
    | ControllerActionReference;
