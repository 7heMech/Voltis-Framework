import { Job } from "#voltis/modules/Application/Job";
import { QueuedWorkLog } from "../Services/QueuedWorkLog";

// A job that takes no payload.
export class RebuildLedgerJob extends Job
{
    public async handle(): Promise<void>
    {
        QueuedWorkLog.record("RebuildLedgerJob", this.payload);
    }
}
