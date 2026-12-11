import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { JobFailureKind } from "#voltis/modules/Queue/Enums/JobFailureKind";

/**
 * The result of a worker changing a job it reserved (renewing, finishing,
 * releasing, failing or dropping it): `settled` when the change was made,
 * or `lease-lost` when nothing was changed, because the job is no longer
 * reserved by this worker.
 */
export type LeaseSettlement = "settled" | "lease-lost";

/**
 * How a `runOnce` job's claim on its one start ended: `claimed` means it may
 * run, and `lease-lost` means it must not.
 */
export type StartClaim = "claimed" | "lease-lost";

/** What a finished job's history row records. */
export type JobFinishRecord = {
    readonly durationMs: number;
};

/** Puts a job back to wait for a worker. */
export type JobRelease = {
    readonly availableAt: Instant;

    /** Why it is going back, or `null` for no failure of its own. */
    readonly lastError: string | null;

    /** `false` gives the attempt back, as a drain does for a job it stopped. */
    readonly countAttempt: boolean;
};

/** What a failed job's history row records. */
export type JobFailureRecord = {
    readonly kind: JobFailureKind;
    readonly errorClass: string;
    readonly errorMessage: string;
    readonly errorStack: string | null;

    /**
     * `false` leaves out of the job's attempts the reservation that failed
     * it, which never ran it: a worker that reserved a job only to find that
     * an earlier worker was lost running it, or a row that cannot be run.
     */
    readonly countAttempt: boolean;
};
