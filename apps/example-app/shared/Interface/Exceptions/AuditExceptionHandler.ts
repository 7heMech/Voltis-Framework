import type { Context } from 'voltis/http';
import { ExceptionReport, HttpExceptionHandler } from 'voltis/http';

/**
 * Reporting-only global exception handler — writes an audit log entry for
 * every matched exception and falls through to the framework default for
 * the response shape.
 *
 * Demonstrates the **reporting-only** pattern: only `report()` is
 * overridden. The default `render()` on `HttpExceptionHandler` returns
 * `null`, which signals to the resolver that this handler does not
 * produce a response and the framework default should render instead.
 *
 * Useful for logging-style handlers — Sentry, structured monitoring, or
 * application-level audit trails — where the response shape is fine but a
 * domain-specific log entry is still required.
 *
 * Note: respects the single-log-entry rule. If a per-controller handler
 * already reported the exception, this handler's `report()` is skipped.
 */
export class AuditExceptionHandler extends HttpExceptionHandler
{
    public report(error: unknown, context: Context): ExceptionReport
    {
        return ExceptionReport.warn(
            "Audit: unhandled exception passed through application layer.",
            {
                error: error instanceof Error ? error.message : String(error),
                method: context.request.method,
                path: context.request.pathWithQueryString,
            }
        );
    }
}
