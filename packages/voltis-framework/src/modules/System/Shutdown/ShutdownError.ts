import type { ShutdownReport } from "@voltis/modules/System/Shutdown/ShutdownReport";

/**
 * Base class for graceful-shutdown failures — the rejection family of
 * `app.shutdown()`. A mechanism-failure hierarchy extending `Error`
 * directly (not a domain or HTTP exception): shutdown going wrong is an
 * operational condition, and the signal handler translates it to exit
 * code 1 while embedded callers branch on the subclasses.
 */
export class ShutdownError extends Error
{
    public static readonly displayName: string = "ShutdownError";

    /**
     * The (possibly partial) record of the run that failed — every step
     * that completed before the failure, with durations and outcomes.
     */
    public readonly report: ShutdownReport | null;

    public constructor(message: string, report: ShutdownReport | null, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "ShutdownError";
        this.report = report;
    }
}
