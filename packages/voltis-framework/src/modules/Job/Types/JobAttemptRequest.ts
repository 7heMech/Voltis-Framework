import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { Backoff } from "@voltis/modules/Job/Backoff";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";

/** One attempt of a queued job, as a queue driver hands it to `JobKernel`. */
export type JobAttemptRequest = {
    readonly jobId: string;

    /**
     * The class key the job was queued under, found again through the
     * container.
     */
    readonly jobClassKey: string;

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
};
