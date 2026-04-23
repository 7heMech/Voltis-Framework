import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { Context } from "@voltis/modules/Http/Context";
import type { RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

/**
 * Invokes a plain-function route handler and validates its return value against
 * the strict `context.response`-only contract.
 *
 * This class is the plain-handler counterpart to `ControllerActionInvoker`.
 * Both enforce the same response contract at the point of handler execution:
 *
 * - **Return `context.response`** (required). Every response method on
 *   `context.response` returns `this`, so `return context.response.json(...)` is
 *   the idiomatic form. For no-body responses use `context.response.empty()` (204
 *   by default) or its `noContent()` alias.
 * - **No void / forgot-return** — throws with a suggestion towards `empty()`.
 * - **No fresh `HttpResponse` instance** — throws. A fresh instance would silently
 *   bypass framework middleware that writes to `context.response` during the onion
 *   unwind (CORS headers, response timing, tracing, etc.).
 * - **No other return type** (plain object, string, etc.) — throws.
 *
 * The class is shared between `Router.defaultPlainHandlerInvoker` and
 * `HttpKernel.createRouteHandlerInvoker` so both entry-points enforce the contract
 * identically.
 */
export class PlainHandlerInvoker
{
    public async invoke(handler: RoutePlainHandler, context: Context): Promise<HttpResponse>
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
}
