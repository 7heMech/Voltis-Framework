import type { Context } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';

/**
 * Reporting-only global exception handler — writes an audit log entry for
 * every matched exception and falls through to the framework default for
 * the response shape.
 *
 * Demonstrates the **reporting-only** pattern: only `report()` is
 * overridden. `report()` always fires when the handler matches (subject
 * to the single-log-entry rule — skipped if an upstream per-controller
 * handler already reported). The default `render()` on
 * `HttpExceptionHandler` returns `null`, so the framework default still
 * shapes the response.
 *
 * Useful for logging-style handlers — Sentry, structured monitoring, or
 * application-level audit trails — where the response shape is fine but a
 * domain-specific log entry is still required.
 */
export class AuditExceptionHandler extends HttpExceptionHandler
{
    public static readonly displayName: string = 'AuditExceptionHandler';

    public override report(error: unknown, context: Context): ExceptionReport
    {
        return ExceptionReport.warn(
            "Audit: unhandled exception passed through application layer.",
            {
                error: error instanceof Error ? error.message : String(error),
                method: context.request.method,
                // The path alone: a query string can carry a link's one-time
                // token, which must not be written to a log. The framework
                // adds the address itself, as `url`, with such values hidden.
                path: context.request.path,
            }
        );
    }
}
