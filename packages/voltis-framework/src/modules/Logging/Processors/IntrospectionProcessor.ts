import type { ProcessorContract } from "#voltis/modules/Logging/Contracts/ProcessorContract";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";

type CallSiteInfo = {
    readonly file: string;
    readonly line: number;
    readonly function: string;
};

/**
 * Walks the current stack trace and attaches the originating call site's
 * file/line/function as `extra.source`.
 *
 * Disabled by default. `new Error().stack` is relatively cheap on V8 but not
 * free, and the result is rarely useful for routine logs — enable per-env
 * (typically just locally) via `config('logging.processors.introspection')`.
 *
 * The walker skips frames originating from inside the Logging module itself
 * (Logger, ChannelLogger, LogQueue, the processor pipeline) so the reported
 * call site is the user-meaningful one.
 */
export class IntrospectionProcessor implements ProcessorContract
{
    private static readonly LOGGING_FRAME_PATTERN = /\/Logging\/(?:Logger|ChannelLogger|LogQueue|Processors\/[A-Za-z]+|Helpers\/log)\.[jt]s/u;

    public process(record: LogRecord): LogRecord
    {
        const callSite = this.findUserCallSite();

        if (callSite !== null)
        {
            record.extra.source = callSite;
        }

        return record;
    }

    private findUserCallSite(): CallSiteInfo | null
    {
        const stack = new Error().stack;

        if (typeof stack !== "string")
        {
            return null;
        }

        const stackLines = stack.split("\n").slice(1);

        for (const rawLine of stackLines)
        {
            const trimmedLine = rawLine.trim();

            if (IntrospectionProcessor.LOGGING_FRAME_PATTERN.test(trimmedLine))
            {
                continue;
            }

            const parsed = this.parseStackFrame(trimmedLine);

            if (parsed !== null)
            {
                return parsed;
            }
        }

        return null;
    }

    private parseStackFrame(stackLine: string): CallSiteInfo | null
    {
        // V8 stack frames look like:
        //   "at functionName (path/to/file.ts:42:7)"
        //   "at path/to/file.ts:42:7"
        const namedMatch = stackLine.match(/^at\s+([^(]+?)\s+\(([^:]+):(\d+):(?:\d+)\)$/u);

        if (namedMatch !== null)
        {
            return {
                function: (namedMatch[1] ?? "<anonymous>").trim(),
                file: namedMatch[2] ?? "",
                line: Number.parseInt(namedMatch[3] ?? "0", 10),
            };
        }

        const anonymousMatch = stackLine.match(/^at\s+([^:]+):(\d+):(?:\d+)$/u);

        if (anonymousMatch !== null)
        {
            return {
                function: "<anonymous>",
                file: anonymousMatch[1] ?? "",
                line: Number.parseInt(anonymousMatch[2] ?? "0", 10),
            };
        }

        return null;
    }
}
