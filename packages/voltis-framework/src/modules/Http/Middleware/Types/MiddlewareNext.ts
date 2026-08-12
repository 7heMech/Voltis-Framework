import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";

/**
 * Callback middleware uses to advance the request to the next middleware (or to the
 * route handler at the end of the chain). Resolves to the HttpResponse produced
 * downstream, so middleware can inspect or transform the response after the inner
 * chain has unwound:
 *
 *   public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
 *   {
 *       const response = await next();
 *       response.setHeader("X-Request-Id", crypto.randomUUID());
 *       return response;
 *   }
 */
export type MiddlewareNext = () => Promise<HttpResponse>;
