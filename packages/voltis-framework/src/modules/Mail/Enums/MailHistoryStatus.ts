/**
 * What became of a mail, as its row in the mail history says:
 *
 * - `Sent`: its mailer took the mail.
 * - `Failed`: the mail was not sent and will not be tried again.
 * - `OutcomeUnknown`: the queue worker sending the mail was lost while it
 *   was being sent, so the mail may have arrived.
 */
export const MailHistoryStatus = {
    Sent: "sent",
    Failed: "failed",
    OutcomeUnknown: "outcome-unknown",
} as const;

export type MailHistoryStatus = typeof MailHistoryStatus[keyof typeof MailHistoryStatus];
