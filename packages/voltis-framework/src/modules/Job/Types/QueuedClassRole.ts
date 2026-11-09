/**
 * The part a class plays in queued work, which an `InvalidJobClassError`
 * names:
 *
 * - `job`: a job class.
 * - `listener`: a queued listener.
 * - `event`: the class of an event queued for a listener.
 */
export type QueuedClassRole = "job" | "listener" | "event";
