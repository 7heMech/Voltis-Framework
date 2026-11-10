import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * One run of a schedule entry, as a worker claims it: only one worker's
 * claim of a run succeeds, and that worker's job is the one queued.
 */
export type ScheduledRunClaim = {
    /** The entry's stable key, which its record is kept under. */
    readonly taskKey: string;

    /** The key of the job the entry queues, kept beside it for a person reading the table. */
    readonly jobKey: string;

    /** When the run was due: the time it was scheduled for, never when it is queued. */
    readonly dueAt: Instant;
};
