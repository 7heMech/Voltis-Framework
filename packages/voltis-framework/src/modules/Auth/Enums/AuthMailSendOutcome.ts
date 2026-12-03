/**
 * What the mail sender did with one auth email:
 *
 * - `Sent`: the link or code was made and its email handed to the
 *   mailer.
 * - `UserGone`: no live user has the id, so nothing was made.
 * - `AlreadyVerified`: a verification code was asked for, and the
 *   user's address is verified.
 * - `NotVerified`: a magic link was asked for, and the user's address
 *   is not verified. A magic link signs in a verified address only.
 * - `AlreadyHasPassword`: a first-password link was asked for, and the
 *   account has a password.
 * - `TooSoon`: a link or code of that kind was made for the user less
 *   than its `resendAfter` setting ago.
 * - `NoChangeWaiting`: a code for a change of address was asked for,
 *   and no change of the user's waits for one: it was cancelled,
 *   confirmed or dropped since the email was asked for.
 *
 * Nothing is made or sent for any outcome but `Sent`.
 */
export const AuthMailSendOutcome = {
    Sent: "sent",
    UserGone: "user-gone",
    AlreadyVerified: "already-verified",
    NotVerified: "not-verified",
    AlreadyHasPassword: "already-has-password",
    TooSoon: "too-soon",
    NoChangeWaiting: "no-change-waiting",
} as const;

export type AuthMailSendOutcome = typeof AuthMailSendOutcome[keyof typeof AuthMailSendOutcome];
