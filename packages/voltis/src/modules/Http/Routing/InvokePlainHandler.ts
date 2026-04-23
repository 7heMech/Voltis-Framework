import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { Context } from "@voltis/modules/Http/Context";
import type { RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

/**
 * Invokes a plain-function route handler and normalises its return value into a
 * concrete `HttpResponse`.
 *
 * The RoutePlainHandler contract allows two return shapes:
 *
 * - **Return an `HttpResponse`** — used directly.
 * - **Return nothing (`void`)** — the framework synthesises a fresh empty
 *   `HttpResponse` (200 OK, no headers, no body).
 *
 * `context.response` mutations are intentionally NOT used as a fallback when the
 * handler returns void. A handler that mutates `context.response` and forgets to
 * return silently drops those mutations, making the "mutate-and-forget-return"
 * anti-pattern immediately visible rather than silently masking it.
 *
 * Anything other than `HttpResponse` or `void` throws a loud runtime error with
 * the received type named — this covers handlers that bypass the type system via
 * an `any`/`unknown` cast.
 *
 * This helper is extracted to eliminate verbatim duplication between
 * `Router.defaultPlainHandlerInvoker` and `HttpKernel.createRouteHandlerInvoker`.
 * Both entry-points behave identically for plain handlers; centralising the logic
 * here ensures that future changes to the error message or void behaviour are
 * applied consistently in both paths.
 */
export async function invokePlainHandler(
    handler: RoutePlainHandler,
    context: Context
): Promise<HttpResponse>
{
    const response = await handler(context);

    if (response === undefined)
    {
        return new HttpResponse();
    }

    if (!(response instanceof HttpResponse))
    {
        throw new Error(
            `Route handler must either return an HttpResponse (e.g. \`return context.response.json(...)\`) or return nothing. ` +
            `Received '${typeof response}' instead.`
        );
    }

    return response;
}
