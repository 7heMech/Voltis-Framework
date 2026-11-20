import type { Context, HttpResponse } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler, HttpStatus } from 'voltis/http';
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
 * One request is left to the framework: a form a browser submitted, which
 * `render()` passes on by returning `null`. The framework's default
 * handler then redirects the browser back to the form, with the messages
 * and the input flashed for the form to show.
 *
 * The body keeps the messages under `errors`, by field, as the
 * framework's own 422 does. That is the shape `voltis/client` reads a
 * failed validation from, so the app's Vue pages get each field's
 * messages; under another key the client would treat the answer as a
 * plain failure.
 *
 * Declared on the `exceptionHandlers` field of the userland `HttpKernel`
 * class in `bootstrap/HttpKernel.ts` (which extends `HttpKernelDefinition`).
 */
export class ValidationExceptionHandler extends HttpExceptionHandler
{
    public static readonly displayName: string = 'ValidationExceptionHandler';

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
        // A form a browser submitted wants a page, not JSON: return null,
        // and the framework's default handler redirects back to the form.
        const isSubmittedForm = context.request.isGet() === false
            && context.request.isHead() === false
            && context.request.wantsHtml();

        if (error instanceof ValidationException && isSubmittedForm === false)
        {
            // `ValidationException` is channel-agnostic and lives in
            // `voltis/validation` (not `voltis/http`), so the response
            // shape and status code are an HTTP-side decision. The
            // conventional mapping is 422 Unprocessable Entity — use
            // the named constant rather than a literal so the
            // convention is grep-able and a future framework-wide
            // change to the canonical status surfaces here.
            return context.response.json(
                {
                    code: 'validation_failed',
                    message: error.message,
                    errors: error.errors,
                },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        return null;
    }
}
