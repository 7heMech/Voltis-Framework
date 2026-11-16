/**
 * What revoking one session found:
 *
 * - `revoked`: the session was deleted, so it stops working on its next
 *   request.
 * - `not-found`: no session matched, so nothing was deleted. The session
 *   may have expired or been revoked already, or, for
 *   `revokeForUser()`, it belongs to another user.
 */
export type SessionRevocation =
    | { readonly outcome: "revoked" }
    | { readonly outcome: "not-found" };
