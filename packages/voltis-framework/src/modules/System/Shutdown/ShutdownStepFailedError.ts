import { ShutdownError } from "@voltis/modules/System/Shutdown/ShutdownError";
import type { ShutdownReport, ShutdownStepName } from "@voltis/modules/System/Shutdown/ShutdownReport";

/**
 * At least one shutdown step failed. The sequence is best-effort — every
 * later step still ran (one bad hook must not leave the rest un-torn-down)
 * — so this surfaces AFTER the run completes, carrying the first failure
 * as `cause` and the full run as `report` (later failures are in the step
 * records). The signal handler exits 1 on it.
 */
export class ShutdownStepFailedError extends ShutdownError
{
    public static override readonly displayName: string = "ShutdownStepFailedError";

    public readonly step: ShutdownStepName;
    public readonly stepDetail: string | null;

    public constructor(step: ShutdownStepName, stepDetail: string | null, report: ShutdownReport, cause: unknown)
    {
        const describedStep = stepDetail === null ? `'${step}'` : `'${step}' (${stepDetail})`;

        super(
            `Graceful shutdown completed with a failure in step ${describedStep} — see 'cause' and the attached report.`,
            report,
            { cause: cause }
        );
        this.name = "ShutdownStepFailedError";
        this.step = step;
        this.stepDetail = stepDetail;
    }
}
