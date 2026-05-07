import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { ExceptionHandler } from "@voltis/modules/ExceptionHandling/ExceptionHandler";

/**
 * Userland-facing abstract base for **global HTTP** exception handlers.
 *
 * Declare a concrete subclass on the `exceptionHandlers` field of the
 * userland `HttpKernel` class in `bootstrap/HttpKernel.ts` (which extends
 * `HttpKernelDefinition`). The handler will be given a first chance to
 * render an exception thrown anywhere in the request lifecycle, before the
 * framework's default handler runs.
 *
 * Inherits the channel-agnostic `report()` contract from `ExceptionHandler`
 * and adds an HTTP-specific `render()` whose return type is
 * `Promise<HttpResponse | null>`. Future channels (jobs, queues, CLI
 * commands) provide their own subclass of `ExceptionHandler` with a
 * channel-appropriate render contract.
 *
 * Two modes:
 *
 * 1. Render + report — override both methods. `report()` always fires
 *    first and declares the log entry. `render()` runs independently
 *    and returns an `HttpResponse` to produce a custom response shape.
 *
 * 2. Reporting-only — override only `report()`. The default `render()`
 *    returns `null`, which causes the framework default to render the
 *    response while your `report()` writes the log entry. Useful for
 *    logging-style handlers (audit trails, structured monitoring) that
 *    do not need to change the response shape.
 */
export abstract class HttpExceptionHandler extends ExceptionHandler<Context>
{
    /**
     * Override to render a custom response. The default no-op returns null,
     * making the handler reporting-only — it logs via `report()` and falls
     * through to the framework default for rendering.
     */
    public async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
    {
        return null;
    }
}
