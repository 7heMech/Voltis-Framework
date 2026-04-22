import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Contract every middleware must satisfy.
 *
 * Every `handle` call must return an `HttpResponse`. There are exactly two idiomatic
 * shapes — both are explicit about what the middleware produces:
 *
 * 1. **Short-circuit** — return an `HttpResponse` without calling `next()`. The request
 *    never reaches deeper middleware or the route handler. This is the clearest way to
 *    express "stop here and produce this response":
 *
 *        public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
 *        {
 *            if (!authorized) return context.response.text("Unauthorized", 401);
 *            return next();
 *        }
 *
 * 2. **Continue or transform** — call `next()` to advance the chain, optionally
 *    mutate the returned `HttpResponse`, and return it:
 *
 *        public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
 *        {
 *            const response = await next();
 *            response.setHeader("X-Response-Time", elapsed);
 *            return response;
 *        }
 *
 *    The simple pass-through case is just `return next()` — every framework concept
 *    that "decorates" responses (CORS headers, trace IDs, timing, compression, error
 *    envelopes, etc.) fits this shape.
 */
export interface MiddlewareContract
{
    handle(context: Context, next: MiddlewareNext): HttpResponse | Promise<HttpResponse>;
}
