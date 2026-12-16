import { Job } from "#voltis/modules/Application/Job";
import { MailManager } from "#voltis/modules/Mail/MailManager";
import { SendingScopedMail } from "../Mail/SendingScopedMail";
import { SendingJournal } from "../Services/SendingJournal";

/** Sends `SendingScopedMail` twice to its payload's recipient, from inside one job attempt. */
export class SendingScopedMailJob extends Job<{ readonly recipient: string }>
{
    public static override readonly displayName: string = "SendingScopedMailJob";

    public constructor(private readonly mail: MailManager)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        const first = await this.mail.to(this.payload.recipient).send(SendingScopedMail);
        const second = await this.mail.to(this.payload.recipient).send(SendingScopedMail);

        SendingJournal.record({ sentBy: "SendingScopedMailJob", messageIds: [first.messageId, second.messageId] });
    }
}
