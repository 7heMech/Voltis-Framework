import { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";

/** Drops whatever its job throws. */
export class DropJobExceptionHandler extends JobExceptionHandler
{
    public override async render(): Promise<JobOutcome>
    {
        return JobOutcome.drop();
    }
}
