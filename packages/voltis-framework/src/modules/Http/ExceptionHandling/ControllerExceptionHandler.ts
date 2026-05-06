import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { ExceptionHandler } from "@voltis/modules/ExceptionHandling/ExceptionHandler";

/**
 * Userland-facing abstract base for **per-controller** HTTP exception
 * handlers.
 *
 * Attach a concrete subclass to a controller via the static
 * `exceptionHandler` property:
 *
 *   class MyController extends Controller
 *   {
 *       protected static override exceptionHandler = MyControllerExceptionHandler;
 *   }
 *
 * Inherits the channel-agnostic `report()` contract from `ExceptionHandler`
 * and adds an HTTP-specific `render()` whose return type is
 * `Promise<HttpResponse | null>` — same render contract as the global
 * `HttpExceptionHandler`, but scoped to one controller (and its
 * subclasses) rather than to the whole app.
 *
 * Two modes:
 *
 * 1. Render + report — override both methods. `render()` returns an
 *    `HttpResponse` to fully handle the exception; `report()` is not
 *    called in that branch. Log explicitly inside `render()` if you need
 *    a record.
 *
 * 2. Reporting-only — override only `report()`. The default `render()`
 *    returns `null`, so the framework default renders the response while
 *    your `report()` writes an enriched log entry for this controller.
 */
export abstract class ControllerExceptionHandler extends ExceptionHandler<Context>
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
