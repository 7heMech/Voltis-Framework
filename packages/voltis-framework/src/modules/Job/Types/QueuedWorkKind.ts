/**
 * What one piece of queued work runs:
 *
 * - `job`: a job class, with the payload it was queued with.
 * - `listener`: a queued listener, with the event it was queued for.
 */
export type QueuedWorkKind = "job" | "listener";
