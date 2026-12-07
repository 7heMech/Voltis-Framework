/**
 * How a user's verification code stands, as
 * `EmailVerification.codeStatus()` answers it:
 *
 * - `Usable`: the code that was sent can be typed in.
 * - `NoLongerUsable`: the code that was sent has expired, or has had
 *   its last wrong try. The person has a new one sent.
 * - `SendFailed`: the email that carries the code could not be sent,
 *   inside the call that asked for it or by a queue worker, so no code
 *   was mailed. The person has a code sent again straight away: a send
 *   that failed does not count towards the wait for the next code.
 */
export const VerificationCodeState = {
    Usable: "usable",
    NoLongerUsable: "no-longer-usable",
    SendFailed: "send-failed",
} as const;

export type VerificationCodeState = typeof VerificationCodeState[keyof typeof VerificationCodeState];
