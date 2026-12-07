/**
 * Why a user was signed out of a session, as `UserSignedOutEvent`
 * reports it:
 *
 * - `SignedOut`: the request signed the user out, with
 *   `context.auth.invalidateSession()`.
 * - `ReplacedBySignIn`: another user signed in on the same session.
 * - `SessionOutOfDate`: the session's sessions-invalidated stamp is not
 *   the user's. The user was signed out everywhere after the session
 *   was made, by a change of password or of address, and the session
 *   was ended at its next request.
 * - `UserGone`: the user's row is gone, deleted or retired, and the
 *   session was ended at its next request.
 * - `Direct`: the app took the user off the session itself, through
 *   `context.session`.
 *
 * `SignedOut` and `ReplacedBySignIn` are a sign-out the visitor asked
 * for in this request. `SessionOutOfDate` and `UserGone` end a session
 * the visitor last used before the change that ended it.
 */
export const SignOutReason = {
    SignedOut: "signed-out",
    ReplacedBySignIn: "replaced-by-sign-in",
    SessionOutOfDate: "session-out-of-date",
    UserGone: "user-gone",
    Direct: "direct",
} as const;

export type SignOutReason = typeof SignOutReason[keyof typeof SignOutReason];
