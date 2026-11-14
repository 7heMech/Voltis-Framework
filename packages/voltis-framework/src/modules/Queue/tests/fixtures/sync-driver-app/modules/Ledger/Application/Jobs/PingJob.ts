import { Job } from "../../../../shared/Application/Jobs/Job";
import { SyncJobSteps } from "../Services/SyncJobSteps";

// One half of a cycle a case builds: its handle() does what the running
// case set in SyncJobSteps, which queues PongJob, which queues this.
export class PingJob extends Job<null>
{
    public async handle(): Promise<void>
    {
        await SyncJobSteps.runHandle({ jobName: "PingJob", payload: this.payload, context: this.context });
    }

    public override async failed(error: unknown): Promise<void>
    {
        await SyncJobSteps.runFailedHook({ jobName: "PingJob", payload: this.payload, context: this.context, error: error });
    }
}
