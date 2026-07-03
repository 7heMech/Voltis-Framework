import type { CommandContext } from "@voltis/modules/Console/CommandContext";
import type { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * Emit the log entry described by an `ExceptionReport` for the console
 * channel — the CLI sibling of the HTTP `writeExceptionReport`. Every
 * entry carries the command name so it can be traced to an invocation.
 *
 * On the bootless tier (`context.application === null`) no logging
 * pipeline exists by design — the stderr rendering IS the report — so
 * this writes nothing rather than touching an unbooted logger.
 */
export function writeConsoleExceptionReport(report: ExceptionReport, context: CommandContext): void
{
    if (report.isSuppressed || context.application === null)
    {
        return;
    }

    const logContext = { command: context.commandName, ...report.context };
    const channel = log().channel("Console");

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
