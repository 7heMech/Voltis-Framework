import { MailAddressRules } from "@voltis/modules/Mail/Composition/MailAddressRules";

/**
 * Makes the id every mail carries in its `Message-ID` header. The
 * framework makes it, not the mail server's library, so the id is known
 * from the moment a mail is sent or queued, stays the same across a
 * queued mail's attempts, and is the one key its events and its history
 * row share.
 */
export class MessageIdFactory
{
    public static readonly displayName: string = "MessageIdFactory";

    /**
     * A new id, with its angle brackets, on the domain of the mailer's
     * own sender address, which is the domain mail from this app is known
     * by whoever a particular mail says it is from.
     */
    public static create(senderAddress: string): string
    {
        return `<${crypto.randomUUID()}@${MailAddressRules.domainOf(senderAddress)}>`;
    }
}
