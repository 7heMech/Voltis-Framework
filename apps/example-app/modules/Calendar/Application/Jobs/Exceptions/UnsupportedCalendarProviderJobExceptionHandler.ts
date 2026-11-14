import { ExceptionReport } from 'voltis/exceptions';
import { JobExceptionHandler, JobOutcome } from 'voltis/job';
import type { JobContext } from 'voltis/job';

// Mapped in bootstrap/JobKernel.ts. A job naming a calendar provider the app
// has no adapter for can never succeed, so it is dropped rather than retried:
// it gets no further attempt, its failed() hook does not run, and nothing is
// kept in the failed jobs table. The warning it logs is the trace it leaves.
export class UnsupportedCalendarProviderJobExceptionHandler extends JobExceptionHandler
{
    public static override readonly displayName: string = 'UnsupportedCalendarProviderJobExceptionHandler';

    public override report(error: unknown, _context: JobContext): ExceptionReport
    {
        const reason = error instanceof Error ? error.message : String(error);

        return ExceptionReport.warn(`A job for an unsupported calendar provider was dropped. ${reason}`);
    }

    public override async render(_error: unknown, _context: JobContext): Promise<JobOutcome>
    {
        return JobOutcome.drop();
    }
}
