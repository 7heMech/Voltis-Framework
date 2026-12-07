/**
 * Why signing in as another user ended:
 *
 * - `Stopped`: the impersonator stopped it, with
 *   `context.auth.stopImpersonating()`.
 * - `TimeLimit`: it had lasted as long as it was allowed to.
 * - `RuleRefused`: the app's rule, asked again, no longer answered
 *   `true` for the two users.
 * - `UserGone`: the other user's row is gone: deleted, or retired.
 * - `SessionEnded`: the impersonator's own session ended, by a sign-out
 *   or because it stopped being theirs.
 */
export const ImpersonationEndReason = {
    Stopped: "stopped",
    TimeLimit: "time-limit",
    RuleRefused: "rule-refused",
    UserGone: "user-gone",
    SessionEnded: "session-ended",
} as const;

export type ImpersonationEndReason = typeof ImpersonationEndReason[keyof typeof ImpersonationEndReason];
