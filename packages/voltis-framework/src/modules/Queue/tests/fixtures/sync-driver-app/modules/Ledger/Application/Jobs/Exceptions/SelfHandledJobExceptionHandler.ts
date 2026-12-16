import type { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { JobExceptionHandler } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type { JobContext } from "#voltis/modules/Job/JobContext";
import type { JobOutcome } from "#voltis/modules/Job/JobOutcome";
import { SyncJobSteps } from "../../Services/SyncJobSteps";

// The handler attached to SelfHandledJob, which behaves as the running
// case set in SyncJobSteps. A step the case left unset behaves as the
// base class does.
export class SelfHandledJobExceptionHandler extends JobExceptionHandler
{
    public override report(error: unknown, context: JobContext): ExceptionReport
    {
        const reportStep = SyncJobSteps.handler().report;

        return reportStep === undefined ? super.report(error, context) : reportStep(error, context);
    }

    public override async render(error: unknown, context: JobContext): Promise<JobOutcome | null>
    {
        const renderStep = SyncJobSteps.handler().render;

        return renderStep === undefined ? null : renderStep(error, context);
    }
}
