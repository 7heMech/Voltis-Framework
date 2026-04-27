import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Contract every middleware must satisfy.
 *
 * Every request has exactly one response object — `context.response` — and every
 * middleware returns that instance. There are exactly two idiomatic shapes:
 *
 * 1. **Short-circuit** — return `context.response` without calling `next()`. The
 *    request never reaches deeper middleware or the route handler. Use this for
 *    auth rejections, rate-limit denials, and similar stop-here cases:
 *
 *        public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
 *        {
 *            if (!authorized) return context.response.text("Unauthorized", 401);
 *            return next();
 *        }
 *
 * 2. **Continue or transform** — call `next()` to advance the chain, optionally
 *    inspect/mutate the returned response, and return it. `next()` always returns
 *    `context.response`, so the mutation and the return land on the same object:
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
 *
 * ### Middleware must NOT return a fresh `HttpResponse`
 *
 * Returning any `HttpResponse` instance that isn't `context.response` is rejected
 * at runtime. Constructing `new HttpResponse()` and returning it would silently
 * bypass any framework decorator that writes to `context.response` (CORS headers,
 * tracing, response timing, etc.). By pinning the contract to `context.response`,
 * decorators always land on the right object.
 */
export interface MiddlewareContract
{
    // The runner always calls handle(context, next). Extra params beyond next
    // are declared on concrete subclasses and spread in by MiddlewareResolver
    // when a BoundMiddlewareReference produced by Middleware.with() is dispatched.
    handle(context: Context, next: MiddlewareNext, ...params: unknown[]): HttpResponse | Promise<HttpResponse>;
}
