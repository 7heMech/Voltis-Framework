import { Job } from "../../../../shared/Application/Jobs/Job";
import { SyncJobSteps } from "../Services/SyncJobSteps";

// The other half of a cycle a case builds: its handle() does what the
// running case set in SyncJobSteps, which queues PingJob, which queues this.
export class PongJob extends Job<null>
{
    public async handle(): Promise<void>
    {
        await SyncJobSteps.runHandle({ jobName: "PongJob", payload: this.payload, context: this.context });
    }

    public override async failed(error: unknown): Promise<void>
    {
        await SyncJobSteps.runFailedHook({ jobName: "PongJob", payload: this.payload, context: this.context, error: error });
    }
}
