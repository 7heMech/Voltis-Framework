import { Listener } from "@voltis/modules/Application/Listener";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import type { SendingRequestedEvent } from "../Events/SendingRequestedEvent";
import { SendingScopedMail } from "../Mail/SendingScopedMail";
import { SendingJournal } from "../Services/SendingJournal";

/** A queued listener that sends `SendingScopedMail` twice to the recipient its event names. */
export class SendingQueuedListener extends Listener
{
    public static override readonly displayName: string = "SendingQueuedListener";

    public static override readonly queued: boolean = true;

    public constructor(private readonly mail: MailManager)
    {
        super();
    }

    public async handle(event: SendingRequestedEvent): Promise<void>
    {
        const first = await this.mail.to(event.recipient).send(SendingScopedMail);
        const second = await this.mail.to(event.recipient).send(SendingScopedMail);

        SendingJournal.record({ sentBy: "SendingQueuedListener", messageIds: [first.messageId, second.messageId] });
    }
}
