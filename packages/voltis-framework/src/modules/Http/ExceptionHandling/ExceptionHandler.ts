import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { ExceptionReport } from "@voltis/modules/Http/ExceptionHandling/ExceptionReport";

/**
 * Userland-facing abstract base for global exception handlers.
 *
 * Register a concrete subclass on `bootstrap/Kernel.ts` via the
 * `exceptionHandlers` mapping const. The handler will be given a first chance
 * to render an exception thrown anywhere in the request lifecycle, before the
 * framework's default handler runs.
 *
 * Two modes:
 *
 * 1. Render + report — override both methods. `render()` returns an
 *    `HttpResponse` to fully handle the exception. `report()` is not called
 *    when `render()` returns a response — log explicitly inside `render()`
 *    if you need a record.
 *
 * 2. Reporting-only — override only `report()`. The default `render()`
 *    returns `null`, which causes the framework default to render the
 *    response while your `report()` writes the log entry. Useful for
 *    logging-style handlers (audit trails, structured monitoring) that
 *    do not need to change the response shape.
 */
export abstract class ExceptionHandler
{
    /**
     * Declare the log behaviour for this exception. Returning
     * `ExceptionReport.error/warn/info(...)` writes a log entry; returning
     * `ExceptionReport.suppress()` is an explicit, visible opt-out.
     *
     * Called only when `render()` returns `null`, and only when no upstream
     * layer has already reported (single-log-entry rule). Returning a value
     * is required — the type signature exists so the framework can guarantee
     * a missing log entry never happens by accident.
     */
    public abstract report(error: unknown, context: Context): ExceptionReport;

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
