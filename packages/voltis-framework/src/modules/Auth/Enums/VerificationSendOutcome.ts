/**
 * What `EmailVerification.send()` did, so a page can say which:
 *
 * - `Requested`: a code is on its way to the user's address.
 * - `TooSoon`: a code was sent to the user less than
 *   `auth.verification.resendAfter` ago, and nothing was sent now.
 * - `AlreadyVerified`: the user's address is verified, and nothing was
 *   sent.
 */
export const VerificationSendOutcome = {
    Requested: "requested",
    TooSoon: "too-soon",
    AlreadyVerified: "already-verified",
} as const;

export type VerificationSendOutcome = typeof VerificationSendOutcome[keyof typeof VerificationSendOutcome];
