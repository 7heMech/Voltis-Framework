import { MailMessage } from "@voltis/modules/Mail/MailMessage";
import { QueueingAttemptNote } from "../Services/QueueingAttemptNote";
import { QueueingBuildLog } from "../Services/QueueingBuildLog";

export type QueueingReceiptMailProps = {
    readonly orderId: string;
};

/**
 * A mail class with nothing declared about the queue, so a queued one
 * gets the module's default of one attempt. It records each build, with
 * the dependency the container gave it.
 */
export class QueueingReceiptMail extends MailMessage<QueueingReceiptMailProps>
{
    public static override readonly displayName: string = "QueueingReceiptMail";

    public constructor(attemptNote: QueueingAttemptNote)
    {
        super();
        QueueingBuildLog.record("QueueingReceiptMail", attemptNote.number);
    }

    public override subject(): string
    {
        return `Receipt for order ${this.props.orderId}`;
    }

    public override text(): string
    {
        return `Thank you for order ${this.props.orderId}.`;
    }
}
