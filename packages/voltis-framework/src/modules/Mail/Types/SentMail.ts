/**
 * What `send()` resolves with: what the mail server made of the mail.
 */
export type SentMail = {
    /** The message's id, with its angle brackets. */
    readonly messageId: string;

    /** The addresses the server took the mail for. */
    readonly accepted: readonly string[];

    /** The addresses the server refused, when it took the mail for the others. */
    readonly rejected: readonly string[];

    /** The id a mail API gave the mail, or `null` from a driver that has none, such as SMTP. */
    readonly providerMessageId: string | null;
};
