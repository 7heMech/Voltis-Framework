import type { Duration } from "@voltis/modules/DateTime/Duration";
import { InvalidJobOutcomeError } from "@voltis/modules/Job/Errors/InvalidJobOutcomeError";

/**
 * What should happen to a job after an attempt failed: what a
 * `JobExceptionHandler.render()` returns to claim the decision.
 *
 * - `JobOutcome.retry()` tries again if attempts remain, after `after`
 *   or the job's backoff. With none remaining, it is a final failure, so
 *   a handler cannot keep a job alive for ever. `after` must be a
 *   `Duration` of a fixed length, so not months or years, and not
 *   negative, or `InvalidJobOutcomeError` is thrown. A wait so long that
 *   the queue could not store when it ends fails the job instead.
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
        if (after !== undefined)
        {
            JobOutcome.requireRetryWait(after);
        }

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

    /**
     * Judged by its shape rather than `instanceof`, since a handler may hold
     * a `Duration` from another bundle copy.
     */
    private static requireRetryWait(after: Duration): void
    {
        if (typeof after?.hasCalendarUnits !== "function" || typeof after.toMilliseconds !== "function")
        {
            throw new InvalidJobOutcomeError("a retry's wait must be a Duration.");
        }

        if (after.hasCalendarUnits())
        {
            throw new InvalidJobOutcomeError("a retry's wait must have a fixed length, so not months or years.");
        }

        const milliseconds = after.toMilliseconds();

        if (Number.isSafeInteger(milliseconds) === false || milliseconds < 0)
        {
            throw new InvalidJobOutcomeError("a retry's wait must be a non-negative, whole number of milliseconds.");
        }
    }
}
