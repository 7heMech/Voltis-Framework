import type { Context } from "@voltis/modules/Http/Context";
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
        destination: MiddlewareNext
    ): Promise<void>
    {
        // Skip the pipeline entirely when there is no middleware to run.
        if (middlewareReferences.length === 0)
        {
            await destination();
            return;
        }

        // Tracks the last middleware index that was executed to prevent double next() calls.
        let lastCalledMiddlewareIndex = -1;
        let pipelineCompleted = false;

        const invokeMiddleware = async (middlewareIndex: number): Promise<void> =>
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
                await destination();
                return;
            }

            const resolvedMiddleware = this.middlewareResolver.resolve(middlewareReferences[middlewareIndex]!);

            await resolvedMiddleware.handle(context, async () => {
                // next() advances to the next middleware in the pipeline.
                await invokeMiddleware(middlewareIndex + 1);
            });
        };

        // Start middleware execution from the first registered middleware.
        await invokeMiddleware(0);

        // Mark the pipeline as completed so any leaked next() references are caught.
        pipelineCompleted = true;
    }
}
