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
 * Handlers may produce a response in one of two ways:
 *
 * 1. **Return an `HttpResponse`** (recommended). Every response method on
 *    `context.response` returns `this`, so `return context.response.json(...)` is the
 *    idiomatic shape. The framework uses the returned value to finalise the response,
 *    and TypeScript rejects handlers that try to return any other type — so "return
 *    the wrong thing" becomes a compile-time error.
 *
 * 2. **Return nothing (`void`)** and mutate `context.response` directly. The framework
 *    falls back to the mutated response when the handler doesn't return one. This
 *    shape is lighter for cases that only tweak headers/status with no body, but
 *    you lose the compile-time guarantee that the handler produced a response.
 *
 * Anything else — returning a plain object, a string, a number, etc. — is rejected
 * by the type, and the runtime invoker throws if something slips through via cast.
 */
export type RoutePlainHandler<RouteParams extends object = RouteParamValues> = (
    context: RouteContext<RouteParams>
) => HttpResponse | void | Promise<HttpResponse | void>;

export type RouteHandler<RouteParams extends object = RouteParamValues> =
    | RoutePlainHandler<RouteParams>
    | ControllerActionReference;
