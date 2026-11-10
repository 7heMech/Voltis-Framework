/**
 * What became of a claim on one run of a schedule entry:
 *
 * - `queued`: this worker's claim succeeded, and its job is queued.
 * - `already-queued`: a run at least as late was queued before, by this
 *   worker or another, so nothing was queued.
 */
export type ScheduledRunPush = "queued" | "already-queued";

/**
 * What became of beginning a schedule entry's record:
 *
 * - `begun`: the entry had no record, and has one now.
 * - `already-known`: it had one, which is left as it is.
 */
export type ScheduleBeginning = "begun" | "already-known";
