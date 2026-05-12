import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';
import { ValidationException } from 'voltis/validation';

/**
 * Global exception handler for `ValidationException` — produces a custom
 * response shape that's consistent across every controller in the app.
 *
 * Demonstrates the **render + report** pattern: both methods are
 * overridden. When a `ValidationException` is matched, `report()` fires
 * first (logging at info level) and `render()` runs independently to
 * produce the custom 422 response. Both always run — they are independent
 * concerns. The framework default's render is skipped because `render()`
 * here returns a response.
 *
 * Declared on the `exceptionHandlers` field of the userland `HttpKernel`
 * class in `bootstrap/HttpKernel.ts` (which extends `HttpKernelDefinition`).
 */
export class ValidationExceptionHandler extends HttpExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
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
