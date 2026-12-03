/**
 * What `EmailVerification.send()` did, so a page can say which. It is
 * the `outcome` of the call's `VerificationSendReport`:
 *
 * - `Requested`: a code is on its way to the user's address.
 * - `TooSoon`: a code was sent to the user less than
 *   `auth.verification.resendAfter` ago, and nothing was sent now.
 * - `AlreadyVerified`: the user's address is verified, and nothing was
 *   sent.
 * - `SendFailed`: the email was sent inside the call, and the mailer
 *   could not send it. The report's `error` says why. The code's row is
 *   kept with no code, which `EmailVerification.codeStatus()` reads as
 *   `send-failed`, and it holds back no next code, so the user can ask
 *   again at once. The failure has been logged. An app whose auth mail
 *   a queue worker sends never gets this answer: the call answers
 *   `Requested` once the email is queued, and a send the worker could
 *   not make shows in `codeStatus()` alone.
 */
export const VerificationSendOutcome = {
    Requested: "requested",
    TooSoon: "too-soon",
    AlreadyVerified: "already-verified",
    SendFailed: "send-failed",
} as const;

export type VerificationSendOutcome = typeof VerificationSendOutcome[keyof typeof VerificationSendOutcome];
