import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, ValidationException } from 'voltis/http';

/**
 * Global exception handler for `ValidationException` — produces a custom
 * response shape that's consistent across every controller in the app.
 *
 * Demonstrates the **render + report** pattern: both methods are
 * implemented. `render()` produces the response when the matched exception
 * fires; `report()` is only consulted when `render()` returns `null` (it
 * does not in this handler), so in practice the framework default never
 * gets a chance to log this kind of error.
 *
 * Registered on `bootstrap/Kernel.ts` via the `exceptionHandlers` mapping.
 */
export class ValidationExceptionHandler extends HttpExceptionHandler
{
    public report(error: unknown, _context: Context): ExceptionReport
    {
        // 4xx validation errors are client-input issues — log at info so
        // the volume doesn't drown out signal in the HTTP error stream.
        return ExceptionReport.info(
            error instanceof Error ? error.message : "Validation failed.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof ValidationException)
        {
            return context.response.json(
                {
                    code: 'validation_failed',
                    message: error.message,
                    fields: error.errors,
                },
                422
            );
        }

        return null;
    }
}
