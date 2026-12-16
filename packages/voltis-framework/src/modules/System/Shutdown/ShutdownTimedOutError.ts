import { ShutdownError } from "#voltis/modules/System/Shutdown/ShutdownError";
import type { ShutdownReport, ShutdownStepName } from "#voltis/modules/System/Shutdown/ShutdownReport";

/**
 * The watchdog fired: the shutdown sequence exceeded
 * `app.shutdown.timeoutMs` and was abandoned, naming the step (and, where
 * known, the exact hook) still in flight. The hung step itself cannot be
 * cancelled — its promise is left dangling. The signal handler exits 1 on
 * this; an embedded caller receives it as `app.shutdown()`'s rejection and
 * should be aware the hung work may still pin the event loop.
 */
export class ShutdownTimedOutError extends ShutdownError
{
    public static override readonly displayName: string = "ShutdownTimedOutError";

    public readonly stepInFlight: ShutdownStepName;
    public readonly stepDetail: string | null;
    public readonly timeoutMs: number;

    public constructor(
        stepInFlight: ShutdownStepName,
        stepDetail: string | null,
        timeoutMs: number,
        report: ShutdownReport
    )
    {
        const describedStep = stepDetail === null ? `'${stepInFlight}'` : `'${stepInFlight}' (${stepDetail})`;

        super(
            `Graceful shutdown timed out after ${timeoutMs}ms while step ${describedStep} was still running.`,
            report
        );
        this.name = "ShutdownTimedOutError";
        this.stepInFlight = stepInFlight;
        this.stepDetail = stepDetail;
        this.timeoutMs = timeoutMs;
    }
}
