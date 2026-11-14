/**
 * What one piece of queued work runs:
 *
 * - `job`: a job class, with the payload it was queued with.
 * - `listener`: a queued listener, with the event it was queued for.
 * - `framework`: one of the framework's own jobs, found again by the key
 *   it is registered under rather than by a scanned class's key. It is a
 *   job in every other way.
 */
export type QueuedWorkKind = "job" | "listener" | "framework";
