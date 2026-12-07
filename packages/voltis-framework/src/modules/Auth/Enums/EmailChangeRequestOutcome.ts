/**
 * What `context.auth.requestEmailChange()` did, so a page can say
 * which. It is the `outcome` of the call's `EmailChangeRequestReport`:
 *
 * - `Requested`: the change now waits to be confirmed, and a code is
 *   on its way to the new address.
 * - `TooSoon`: a code for a change of address was sent to the user
 *   less than `auth.verification.resendAfter` ago, to this address or
 *   another, for a change they have since cancelled included. Nothing
 *   was sent, and what waited before still waits.
 * - `SendFailed`: the email was sent inside the call, and the mailer
 *   could not send it. The report's `error` says why, and the failure
 *   has been logged. The change is kept, with its code read as
 *   `send-failed`, and the code can be sent again at once. An app
 *   whose auth mail a queue worker sends never gets this answer: the
 *   call answers `Requested` once the email is queued, and a send that
 *   then fails shows in what `pendingEmailChange()` answers.
 */
export const EmailChangeRequestOutcome = {
    Requested: "requested",
    TooSoon: "too-soon",
    SendFailed: "send-failed",
} as const;

export type EmailChangeRequestOutcome = typeof EmailChangeRequestOutcome[keyof typeof EmailChangeRequestOutcome];
