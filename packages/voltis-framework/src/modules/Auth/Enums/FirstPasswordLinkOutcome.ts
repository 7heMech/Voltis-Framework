/**
 * What `Passwords.sendFirstPasswordLink()` did:
 *
 * - `Requested`: a first-password link is on its way to the user's
 *   address.
 * - `TooSoon`: a link that sets a password was sent to the user less
 *   than `auth.passwords.resendAfter` ago, and nothing was sent now.
 * - `AlreadyHasPassword`: the account has a password, so it has no
 *   first password to set, and nothing was sent.
 */
export const FirstPasswordLinkOutcome = {
    Requested: "requested",
    TooSoon: "too-soon",
    AlreadyHasPassword: "already-has-password",
} as const;

export type FirstPasswordLinkOutcome = typeof FirstPasswordLinkOutcome[keyof typeof FirstPasswordLinkOutcome];
