import { Duration } from "@voltis/modules/DateTime/Duration";
import { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";

/** Asks for a retry whose wait ends past `Instant.LATEST`, which no queue can store. */
export class HugeRetryJobExceptionHandler extends JobExceptionHandler
{
    public override async render(): Promise<JobOutcome>
    {
        return JobOutcome.retry(Duration.ofMilliseconds(8_640_000_000_000_000));
    }
}
