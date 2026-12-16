import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * Whether a request holds its session's lock:
 *
 * - `not-held`: it took none, or has released it.
 * - `held`: it holds the lease as `owner`, on the session row
 *   `sessionId`, until `leaseUntil`. The lease is not renewed, so a
 *   request still running past it is no longer alone.
 */
export type SessionHeldLock =
    | { readonly state: "not-held" }
    | { readonly state: "held"; readonly sessionId: string; readonly owner: string; readonly leaseUntil: Instant };
