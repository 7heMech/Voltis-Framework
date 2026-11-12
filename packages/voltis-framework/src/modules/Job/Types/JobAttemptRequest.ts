import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { Backoff } from "@voltis/modules/Job/Backoff";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";
import type { QueuedWorkKind } from "@voltis/modules/Job/Types/QueuedWorkKind";

/**
 * One attempt of a queued job, or of a delivery to a queued listener, as
 * a queue driver hands it to `JobKernel`.
 */
export type JobAttemptRequest = {
    readonly jobId: string;

    /** What the attempt runs: a job, or a queued listener with its event. */
    readonly kind: QueuedWorkKind;

    /**
     * The class key the job or the queued listener was queued under,
     * found again through the container.
     */
    readonly jobClassKey: string;

    /** A job's encoded payload, or a queued listener's encoded event. */
    readonly payload: JobPayloadValue;
    readonly queue: string;
    readonly connection: string;

    /** When the job was queued, the same on every attempt. */
    readonly queuedAt: Instant;

    /** This attempt's number, the first being 1. */
    readonly attempt: number;

    readonly maxAttempts: number;

    /** `null` means no limit. */
    readonly timeoutMs: number | null;

    readonly backoff: Backoff;

    /** Why the previous attempt failed, or `null` on a first attempt. */
    readonly previousErrorMessage: string | null;

    /**
     * The queue worker running the attempt, which every line the job
     * runtime logs about it names, or `null` when no worker runs it, as
     * under the sync driver.
     */
    readonly workerId: string | null;

    /**
     * Stops the attempt from outside: a draining worker's time ran out, or
     * its lease was lost. `null` when nothing outside can stop it.
     */
    readonly abortSignal: AbortSignal | null;

    /**
     * Wraps everything the attempt runs, inside its clean async context, so
     * a caller can carry across what that context clears, as the sync driver
     * carries its depth. `null` when there is nothing to carry.
     */
    readonly enterAttemptContext: (<ResultType>(work: () => Promise<ResultType>) => Promise<ResultType>) | null;

    /**
     * Says whether a failure has already been reported by a job this
     * attempt queued on a sync connection, which runs inside the attempt:
     * that job's failure reaches the attempt as the error its code threw,
     * and is not reported a second time, so a chain of sync jobs failing on
     * one error writes one entry. `null` when no job can run inside the
     * attempt, as on a worker.
     */
    readonly isFailureReportedWithin: ((failure: unknown) => boolean) | null;
};
