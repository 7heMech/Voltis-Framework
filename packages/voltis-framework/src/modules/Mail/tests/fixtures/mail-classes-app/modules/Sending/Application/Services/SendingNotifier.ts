import { MailManager } from "#voltis/modules/Mail/MailManager";

/**
 * A wired class that takes the mail manager through its constructor, as
 * a handler or a listener does, and sends one inline mail through it.
 */
export class SendingNotifier
{
    public constructor(private readonly mail: MailManager) {}

    /** The manager the container injected, so a suite can compare it with the one the facade reads. */
    public get injectedManager(): MailManager
    {
        return this.mail;
    }

    public async notify(recipient: string, subject: string): Promise<void>
    {
        await this.mail.to(recipient).send({ subject: subject, text: "Sent through an injected manager." });
    }
}
