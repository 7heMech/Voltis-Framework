import { MailAddressRules } from "@voltis/modules/Mail/Composition/MailAddressRules";
import type { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { MailEnvelopeDraft } from "@voltis/modules/Mail/Types/MailEnvelopeDraft";

/**
 * Makes the id every mail carries in its `Message-ID` header. The
 * framework makes it, not the mail server's library, and makes it when
 * the mail is sent or queued, before the mail is built. So the id is
 * known whatever then happens to the mail, stays the same across a
 * queued mail's attempts, and is the one key its events and its history
 * row share.
 */
export class MessageIdFactory
{
    public static readonly displayName: string = "MessageIdFactory";

    /**
     * A new id, with its angle brackets, for a mail being sent or queued.
     * It is on the domain of the sender `config/mail.ts` names, which is
     * the domain mail from this app is known by whoever a particular
     * mail says it is from. With no sender there, it is on the domain of
     * the sender the call named, and with neither, on the application's
     * own host.
     */
    public static createAtCall(settings: MailSettings, envelopeDraft: MailEnvelopeDraft): string
    {
        const knownSender = settings.defaultSender ?? envelopeDraft.from;
        const domain = knownSender === null
            ? settings.applicationHost
            : MailAddressRules.domainOf(knownSender.address);

        return `<${crypto.randomUUID()}@${domain}>`;
    }
}
