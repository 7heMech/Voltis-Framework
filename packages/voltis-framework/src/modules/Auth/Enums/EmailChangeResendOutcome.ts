import { EmailChangeRequestOutcome } from "#voltis/modules/Auth/Enums/EmailChangeRequestOutcome";

/**
 * What `context.auth.resendEmailChangeCode()` did, so a page can say
 * which. It is the `outcome` of the call's `EmailChangeResendReport`:
 *
 * - every `EmailChangeRequestOutcome`, with the meaning it has there:
 *   `Requested` when a new code is on its way to the address the
 *   change waits for, `TooSoon` and `SendFailed`;
 * - `NothingPending`: no change of the user's waits to be confirmed,
 *   so there is no address to send a code to.
 */
export const EmailChangeResendOutcome = {
    ...EmailChangeRequestOutcome,
    NothingPending: "nothing-pending",
} as const;

export type EmailChangeResendOutcome = typeof EmailChangeResendOutcome[keyof typeof EmailChangeResendOutcome];
