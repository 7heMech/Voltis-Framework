import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

export class MiddlewareRunner
{
    private readonly middlewareResolver: MiddlewareResolver;

    public constructor(middlewareResolver: MiddlewareResolver)
    {
        this.middlewareResolver = middlewareResolver;
    }

    public async run(
        context: Context,
        middlewareReferences: readonly MiddlewareReference[],
        destination: MiddlewareNext,
        requestScopedInstanceStore?: RequestScopedInstanceStore
    ): Promise<HttpResponse>
    {
        // Skip the pipeline entirely when there is no middleware to run.
        if (middlewareReferences.length === 0)
        {
            return await destination();
        }

        // Tracks the last middleware index that was executed to prevent double next() calls.
        let lastCalledMiddlewareIndex = -1;
        let pipelineCompleted = false;

        const invokeMiddleware = async (middlewareIndex: number): Promise<HttpResponse> =>
        {
            // Prevent stale next() references from firing after the pipeline has fully completed.
            if (pipelineCompleted)
            {
                throw new Error("Middleware called next() after the pipeline has already completed.");
            }

            // If the same middleware tries to advance twice, fail fast with a clear error.
            if (middlewareIndex <= lastCalledMiddlewareIndex)
            {
                throw new Error("Middleware cannot call next() multiple times within the same pipeline.");
            }

            lastCalledMiddlewareIndex = middlewareIndex;

            if (middlewareIndex === middlewareReferences.length)
            {
                // End of the onion chain: run the final destination (usually the route handler).
                return await destination();
            }

            const resolvedMiddleware = await this.middlewareResolver.resolve(
                middlewareReferences[middlewareIndex]!,
                requestScopedInstanceStore
            );

            const result = await resolvedMiddleware.handle(context, async () => {
                return await invokeMiddleware(middlewareIndex + 1);
            });

            // Enforce the return-based response contract at runtime as well as at compile
            // time. The MiddlewareContract type requires HttpResponse returns, so this
            // check only fires when a middleware bypasses the type (e.g. cast through
            // `unknown`, declared its return type as `any`, or returned `undefined`
            // implicitly from a missing `return`). Surface a clear error naming the two
            // valid shapes.
            if (!(result instanceof HttpResponse))
            {
                throw new Error(
                    `Middleware must return an HttpResponse — either short-circuit by returning \`context.response.json(...)\` ` +
                    `(or another chained response method), or return the value produced by \`next()\`. ` +
                    `Received '${result === undefined ? "undefined" : typeof result}' instead.`
                );
            }

            // Every request has exactly one response object — `context.response`. Middleware
            // must return that instance (either by returning `context.response.X(...)` directly
            // to short-circuit, or by returning the value produced by `next()`, which is also
            // `context.response`). Returning a fresh HttpResponse would silently bypass any
            // framework decorator that wrote to `context.response` (CORS headers, response
            // timing, tracing) and introduce hard-to-trace output bugs.
            if (result !== context.response)
            {
                throw new Error(
                    "Middleware returned a different HttpResponse instance than `context.response`. " +
                    "Every request has a single response object (`context.response`) and middleware must return it — " +
                    "either via `return context.response.X(...)` (short-circuit) or `return next()` / `return await next()` (pass-through or transform). " +
                    "Constructing a fresh `HttpResponse` and returning it would silently strip framework decorators such as CORS headers."
                );
            }

            return result;
        };

        try
        {
            return await invokeMiddleware(0);
        }
        finally
        {
            // Mark the pipeline as completed so any leaked next() references are caught.
            pipelineCompleted = true;
        }
    }
}
