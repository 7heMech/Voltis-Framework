import { JobExceptionHandler } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import { JobOutcome } from "#voltis/modules/Job/JobOutcome";

/**
 * Takes 300 ms to decide, then fails its job, so a stop can arrive while
 * the job's exception chain is still running, after its code has thrown.
 */
export class LifeSlowChainJobExceptionHandler extends JobExceptionHandler
{
    public static readonly DECISION_MS: number = 300;

    public override async render(): Promise<JobOutcome>
    {
        await Bun.sleep(LifeSlowChainJobExceptionHandler.DECISION_MS);

        return JobOutcome.fail();
    }
}
