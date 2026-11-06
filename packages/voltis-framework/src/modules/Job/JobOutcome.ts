import type { Duration } from "@voltis/modules/DateTime/Duration";

/**
 * What should happen to a job after an attempt failed: what a
 * `JobExceptionHandler.render()` returns to claim the decision.
 *
 * - `JobOutcome.retry()` tries again if attempts remain, after `after`
 *   or the job's backoff. With none remaining, it is a final failure, so
 *   a handler cannot keep a job alive for ever.
 * - `JobOutcome.fail()` fails the job now, whatever attempts remain.
 * - `JobOutcome.drop()` discards the job, keeping no failure record.
 */
export class JobOutcome
{
    public static readonly displayName: string = "JobOutcome";

    private constructor(
        public readonly kind: "retry" | "fail" | "drop",
        public readonly retryAfter: Duration | null
    ) {}

    public static retry(after?: Duration): JobOutcome
    {
        return new JobOutcome("retry", after ?? null);
    }

    public static fail(): JobOutcome
    {
        return new JobOutcome("fail", null);
    }

    public static drop(): JobOutcome
    {
        return new JobOutcome("drop", null);
    }
}
