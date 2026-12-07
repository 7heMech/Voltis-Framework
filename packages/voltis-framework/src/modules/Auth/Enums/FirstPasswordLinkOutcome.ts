/**
 * What `Passwords.sendFirstPasswordLink()` did. It is the `outcome` of
 * the call's `FirstPasswordLinkReport`:
 *
 * - `Requested`: a first-password link is on its way to the user's
 *   address.
 * - `TooSoon`: a link that sets a password was sent to the user less
 *   than `auth.passwords.resendAfter` ago, and nothing was sent now.
 * - `AlreadyHasPassword`: the account has a password, so it has no
 *   first password to set, and nothing was sent.
 * - `SendFailed`: the email was sent inside the call, and the mailer
 *   could not send it. The report's `error` says why. No link was kept,
 *   so another can be asked for at once, and the failure has been
 *   logged. An app whose auth mail a queue worker sends never gets
 *   this answer: the call answers `Requested` once the email is
 *   queued.
 */
export const FirstPasswordLinkOutcome = {
    Requested: "requested",
    TooSoon: "too-soon",
    AlreadyHasPassword: "already-has-password",
    SendFailed: "send-failed",
} as const;

export type FirstPasswordLinkOutcome = typeof FirstPasswordLinkOutcome[keyof typeof FirstPasswordLinkOutcome];
