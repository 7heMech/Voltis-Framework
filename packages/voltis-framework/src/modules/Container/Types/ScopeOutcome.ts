/** Why a request or command scope ended in failure. */
export type ScopeFailureReason = "threw" | "producer-failed" | "disconnected" | "shutdown";

/**
 * How a request or command scope ended: what disposing its store tells
 * the store's disposal listeners, so per-scope teardown can tell work
 * that finished from work that was abandoned. A failure carries why the
 * scope failed, never the error itself: the exception handler reports
 * that, once.
 *
 * - `threw`: the handler or command threw, whether an exception handler
 *   rendered it or not. A throw that is the request's own abort
 *   unwinding the handler records the abort's reason instead.
 * - `producer-failed`: a streamed response's producer failed after the
 *   headers were sent.
 * - `disconnected`: the client went away before the response completed.
 * - `shutdown`: a graceful shutdown cut the request off.
 */
export type ScopeOutcome =
    | { readonly outcome: "completed" }
    | { readonly outcome: "failed"; readonly reason: ScopeFailureReason };
