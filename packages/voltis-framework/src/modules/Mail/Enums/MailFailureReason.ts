/**
 * Why a mail was not sent, which a `MailFailedEvent` carries:
 *
 * - `Rejected`: the mail server judged the mail and refused it, or
 *   refused every recipient. A permanent refusal would be given again
 *   for the same mail; a temporary one may not be, which the error's
 *   `isPermanent` says.
 * - `Transport`: the mail could not be handed to the mail server: the
 *   connection, the encryption, the login or a wait failed. It may
 *   succeed later.
 * - `OutcomeUnknown`: the queue worker sending the mail was lost while it
 *   was being sent, or the attempt sending it passed its timeout, so the
 *   mail may have arrived.
 * - `Error`: anything else, such as a mistake in the mail class or a file
 *   it attaches that is not there.
 */
export const MailFailureReason = {
    Rejected: "rejected",
    Transport: "transport",
    OutcomeUnknown: "outcome-unknown",
    Error: "error",
} as const;

export type MailFailureReason = typeof MailFailureReason[keyof typeof MailFailureReason];
