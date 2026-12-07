/**
 * How the code of a change of address that waits stands, as
 * `context.auth.pendingEmailChange()` answers it:
 *
 * - `BeingSent`: the change was asked for, or a new code was, and the
 *   code has not been made yet. A queue worker makes it as it sends
 *   the email, so this lasts until that worker has run.
 * - `Usable`: the code that was sent can be typed in.
 * - `NoLongerUsable`: the code that was sent has expired, or has had
 *   its last wrong try. The person has a new one sent, or cancels.
 * - `SendFailed`: the email that carries the code could not be sent,
 *   inside the call that asked for it or by a queue worker, so no code
 *   was ever mailed. The person cancels, or has the code sent again
 *   straight away: a send that failed does not count towards the wait
 *   for the next code.
 */
export const PendingEmailChangeCodeState = {
    BeingSent: "being-sent",
    Usable: "usable",
    NoLongerUsable: "no-longer-usable",
    SendFailed: "send-failed",
} as const;

export type PendingEmailChangeCodeState = typeof PendingEmailChangeCodeState[keyof typeof PendingEmailChangeCodeState];
