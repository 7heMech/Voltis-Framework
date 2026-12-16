import { JobExceptionHandler } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import { JobOutcome } from "#voltis/modules/Job/JobOutcome";

/** Fails its job on whatever it throws, attempts left or not. */
export class FailJobExceptionHandler extends JobExceptionHandler
{
    public override async render(): Promise<JobOutcome>
    {
        return JobOutcome.fail();
    }
}
