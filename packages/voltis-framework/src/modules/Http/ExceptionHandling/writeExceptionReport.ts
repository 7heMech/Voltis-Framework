import type { Context } from "#voltis/modules/Http/Context";
import type { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { LoggedRequestAddress } from "#voltis/modules/Http/ExceptionHandling/LoggedRequestAddress";
import { log } from "#voltis/modules/Logging/Helpers/log";

/**
 * Emit the log entry described by an `ExceptionReport`. Shared between
 * `ControllerActionInvoker` (per-controller layer) and
 * `GlobalExceptionResolver` (global layer) so both call sites use the same
 * channel, level mapping, and base context shape.
 *
 * Suppressed reports (`ExceptionReport.suppress()`) write nothing — that's
 * the point. The framework always adds `method` and `url` to the log context
 * so every entry can be traced back to a request without the caller having
 * to remember. `url` is the request's path and query with the value of any
 * query parameter that may carry a secret, such as a link's token, replaced
 * (`LoggedRequestAddress`).
 */
export function writeExceptionReport(report: ExceptionReport, context: Context): void
{
    if (report.isSuppressed)
    {
        return;
    }

    const method = context.request.method;
    const url = LoggedRequestAddress.hidingSecrets(context.request.pathWithQueryString);
    const logContext = { method, url, ...report.context };
    const channel = log().channel("HTTP");

    if (report.level === "error")
    {
        channel.error(report.message, logContext);
    }
    else if (report.level === "warn")
    {
        channel.warn(report.message, logContext);
    }
    else
    {
        channel.info(report.message, logContext);
    }
}
