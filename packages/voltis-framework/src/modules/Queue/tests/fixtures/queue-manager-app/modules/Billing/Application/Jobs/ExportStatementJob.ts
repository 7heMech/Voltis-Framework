import { Job } from "@voltis/modules/Application/Job";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { QueuedWorkLog } from "../Services/QueuedWorkLog";

// A job whose class declares its own queue options, which a call's
// options go over and which go over config/queue.ts.
export class ExportStatementJob extends Job
{
    public static override readonly queue: string = "statements";

    public static override readonly maxAttempts: number = 5;

    public static override readonly timeout: Duration = Duration.ofMinutes(2);

    public static override readonly backoff: Backoff = Backoff.fixed(Duration.ofSeconds(10));

    public static override readonly onLeaseLost: LeaseLost = LeaseLost.Fail;

    public async handle(): Promise<void>
    {
        QueuedWorkLog.record("ExportStatementJob", this.payload);
    }
}
