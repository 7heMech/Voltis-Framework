/** Why a request, command or job scope ended in failure. */
export type ScopeFailureReason = "threw" | "producer-failed" | "disconnected" | "timed-out" | "shutdown" | "session-ended";

/**
 * How a request, command or job scope ended: what disposing its store
 * tells the store's disposal listeners, so per-scope teardown can tell
 * work that finished from work that was abandoned. A failure carries why
 * the scope failed, never the error itself: the exception handler reports
 * that, once.
 *
 * - `threw`: the handler, command or job threw, whatever then answered the
 *   throw (an exception handler, or a middleware catching it around
 *   `next()`), or any other throw in handling the request reached the
 *   kernel. A throw that is the request's own abort unwinding the
 *   handler records the abort's reason instead.
 * - `producer-failed`: a streamed response's producer failed after the
 *   headers were sent.
 * - `disconnected`: the client went away before the response completed.
 * - `timed-out`: a job's attempt passed its timeout.
 * - `shutdown`: a graceful shutdown cut the request or job off.
 * - `session-ended`: a streamed response was ended because the session
 *   it was streamed for ended, or stopped being its user's.
 */
export type ScopeOutcome =
    | { readonly outcome: "completed" }
    | { readonly outcome: "failed"; readonly reason: ScopeFailureReason };
