import { Job } from "#voltis/modules/Application/Job";
import { QueuedWorkLog } from "../Services/QueuedWorkLog";

// A job that must never start twice.
export class ChargeCardJob extends Job<{ readonly chargeId: string }>
{
    public static override readonly runOnce: boolean = true;

    public async handle(): Promise<void>
    {
        QueuedWorkLog.record("ChargeCardJob", this.payload);
    }
}
