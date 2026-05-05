export type ExceptionReportLevel = "error" | "warn" | "info";

export class ExceptionReport
{
    private constructor(
        private readonly suppressed: boolean,
        private readonly reportLevel: ExceptionReportLevel,
        private readonly reportMessage: string,
        private readonly reportContext: Record<string, unknown>
    ) {}

    public static error(message: string, context: Record<string, unknown> = {}): ExceptionReport
    {
        return new ExceptionReport(false, "error", message, context);
    }

    public static warn(message: string, context: Record<string, unknown> = {}): ExceptionReport
    {
        return new ExceptionReport(false, "warn", message, context);
    }

    public static info(message: string, context: Record<string, unknown> = {}): ExceptionReport
    {
        return new ExceptionReport(false, "info", message, context);
    }

    // Explicitly opt out of logging for this exception. This is a conscious,
    // visible choice — it is intentionally harder to do than returning a report.
    public static suppress(): ExceptionReport
    {
        return new ExceptionReport(true, "info", "", {});
    }

    public get isSuppressed(): boolean
    {
        return this.suppressed;
    }

    public get level(): ExceptionReportLevel
    {
        return this.reportLevel;
    }

    public get message(): string
    {
        return this.reportMessage;
    }

    public get context(): Record<string, unknown>
    {
        return this.reportContext;
    }
}
