import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { JobExceptionHandler } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type { JobContext } from "#voltis/modules/Job/JobContext";
import { JobOutcome } from "#voltis/modules/Job/JobOutcome";

// The handler an application maps to RefundDeclinedException in its job
// kernel: a declined refund is dropped, so the code that queued it on a
// sync connection hears no failure.
export class DeclinedRefundJobExceptionHandler extends JobExceptionHandler
{
    public override report(_error: unknown, _context: JobContext): ExceptionReport
    {
        return ExceptionReport.suppress();
    }

    public override async render(_error: unknown, _context: JobContext): Promise<JobOutcome | null>
    {
        return JobOutcome.drop();
    }
}
