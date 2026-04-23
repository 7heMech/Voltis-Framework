import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { Context } from "@voltis/modules/Http/Context";
import type { RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

/**
 * Invokes a plain-function route handler and returns its `HttpResponse`.
 *
 * The RoutePlainHandler contract has a single strict rule: there is exactly one
 * response object per request — `context.response` — and every handler must return
 * it. The recommended form is a `return` off a `context.response.*` chain, e.g.
 * `return context.response.json(...)`. For no-body responses the idiom is
 * `return context.response.empty()` (204 by default) or its `noContent()` alias.
 *
 * Every other return shape is rejected at runtime:
 *
 * - **Forgot to return (`undefined`)** — throws. The TypeScript contract
 *   (`Promise<HttpResponse>`) should catch this at compile time; the runtime guard
 *   is for cases that bypass the type (e.g. methods typed `any`, `unknown` casts,
 *   or handlers whose return type was `void`).
 * - **Returned a fresh `HttpResponse`** — throws. A fresh instance would silently
 *   bypass any framework middleware that writes to `context.response` during the
 *   onion unwind (CORS headers, response timing, tracing, etc.). Copy onto
 *   `context.response` instead.
 * - **Returned anything else** (plain object, string, etc.) — throws.
 *
 * This helper is shared between `Router.defaultPlainHandlerInvoker` and
 * `HttpKernel.createRouteHandlerInvoker` to guarantee both entry-points enforce
 * the contract identically.
 */
export async function invokePlainHandler(
    handler: RoutePlainHandler,
    context: Context
): Promise<HttpResponse>
{
    const response = await handler(context);

    if (response === undefined)
    {
        throw new Error(
            "Route handler did not return an HttpResponse. Every handler must return `context.response` " +
            "(e.g. `return context.response.json(...)`); for empty responses use `context.response.empty()` " +
            "(204 by default) or `context.response.noContent()`. A forgotten `return` is the most likely cause."
        );
    }

    if (!(response instanceof HttpResponse))
    {
        throw new Error(
            `Route handler must return \`context.response\` (e.g. \`return context.response.json(...)\`, ` +
            `or \`return context.response.empty()\` for 204 No Content). ` +
            `Received '${typeof response}' instead.`
        );
    }

    if (response !== context.response)
    {
        throw new Error(
            "Route handler returned a different HttpResponse instance than `context.response`. " +
            "Every request has a single response object (`context.response`) and handlers must return it. " +
            "Constructing a fresh `HttpResponse` and returning it would silently strip framework decorators such as CORS headers — " +
            "copy your data onto `context.response` instead (e.g. `context.response.setStatus(...).setBody(...)`)."
        );
    }

    return response;
}
