import type { ShutdownReport } from "#voltis/modules/System/Shutdown/ShutdownReport";

/**
 * Module-level base for every graceful-shutdown failure — the rejection
 * family of `app.shutdown()`.
 *
 * Userland catches the entire family with a single `instanceof
 * ShutdownError` check around `await app.shutdown()` — every subclass
 * extends this base, so one catch covers the whole family and a caller
 * that needs the detail (the failed step, the hook still in flight)
 * branches on the subclass. The family is exported from `voltis/system`.
 *
 * `ShutdownError` extends `Error` directly — not `DomainException`,
 * `AppException`, or `HttpException` — because shutdown going wrong is an
 * operational / mechanism failure, not a business or application
 * coordination concern: the signal handler translates it to exit code 1,
 * while embedded callers branch on the subclasses. See the three-way
 * taxonomy in `voltis-result-usage.md` Hard rule 1.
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
