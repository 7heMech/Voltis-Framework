/**
 * Why `context.auth.impersonate()` refused to sign a user in as
 * another:
 *
 * - `Rule`: the app's rule did not answer `true` for the two users.
 * - `AlreadyImpersonating`: the user is signed in as another user
 *   already, and one is never started inside another.
 * - `OwnAccount`: the user named themself.
 */
export const ImpersonationRefusal = {
    Rule: "rule",
    AlreadyImpersonating: "already-impersonating",
    OwnAccount: "own-account",
} as const;

export type ImpersonationRefusal = typeof ImpersonationRefusal[keyof typeof ImpersonationRefusal];
