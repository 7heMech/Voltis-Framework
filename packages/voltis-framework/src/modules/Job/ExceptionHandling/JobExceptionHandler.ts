import { ExceptionHandler } from "@voltis/modules/ExceptionHandling/ExceptionHandler";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import type { JobOutcome } from "@voltis/modules/Job/JobOutcome";

/**
 * Userland-facing abstract base for **job-channel** exception handlers,
 * the sibling of `HttpExceptionHandler` and `ConsoleExceptionHandler`.
 *
 * Attach a subclass to one job through its static `exceptionHandler`, or
 * declare it on the `exceptionHandlers` field of the userland `JobKernel`
 * class in `bootstrap/JobKernel.ts`. It gets a chance to decide what
 * happens to a job that failed before the framework's default does.
 *
 * Inherits the channel-agnostic `report()` contract and adds the job
 * render contract: return a `JobOutcome` to claim the decision, or `null`
 * to pass it to the next layer. Overriding only `report()` makes a handler
 * reporting-only, and the default still decides.
 */
export abstract class JobExceptionHandler extends ExceptionHandler<JobContext>
{
    public static readonly displayName: string = "JobExceptionHandler";

    /**
     * Override to claim the decision with a `JobOutcome`. The default
     * returns null, making the handler reporting-only.
     */
    public async render(_error: unknown, _context: JobContext): Promise<JobOutcome | null>
    {
        return null;
    }
}
