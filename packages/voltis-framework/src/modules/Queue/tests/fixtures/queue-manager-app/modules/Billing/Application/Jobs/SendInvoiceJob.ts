import { Job } from "#voltis/modules/Application/Job";
import { QueuedWorkLog } from "../Services/QueuedWorkLog";

export type SendInvoicePayload = {
    readonly invoiceId: string;
    readonly amountPence: number;
};

// A job with a payload and no queue statics of its own, so every option
// it is queued with comes from the call or from config/queue.ts.
export class SendInvoiceJob extends Job<SendInvoicePayload>
{
    public async handle(): Promise<void>
    {
        QueuedWorkLog.record("SendInvoiceJob", this.payload);
    }
}
