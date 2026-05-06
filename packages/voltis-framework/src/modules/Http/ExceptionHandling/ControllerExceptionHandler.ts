import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { ExceptionReport } from "@voltis/modules/Http/ExceptionHandling/ExceptionReport";

/**
 * Userland-facing abstract base for per-controller exception handlers.
 *
 * Attach a concrete subclass to a controller via the static
 * `exceptionHandler` property:
 *
 *   class MyController extends Controller
 *   {
 *       protected static override exceptionHandler = MyControllerExceptionHandler;
 *   }
 *
 * Two modes:
 *
 * 1. Render + report — override both methods. `render()` returns an
 *    `HttpResponse` to fully handle the exception; `report()` is not called
 *    in that branch. Log explicitly inside `render()` if you need a record.
 *
 * 2. Reporting-only — override only `report()`. The default `render()`
 *    returns `null`, so the framework default renders the response while
 *    your `report()` writes an enriched log entry for this controller.
 */
export abstract class ControllerExceptionHandler
{
    /**
     * Declare the log behaviour for this exception. Called only when
     * `render()` returns `null`. Returning `ExceptionReport.suppress()` is
     * an explicit, visible opt-out — required by the signature so a missing
     * log entry never happens by accident.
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
