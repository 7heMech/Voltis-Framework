import { Job } from "../../../../shared/Application/Jobs/Job";
import { SyncJobSteps } from "../Services/SyncJobSteps";

export type RecordingJobPayload = Readonly<Record<string, unknown>> | null;

// A job with no exception handler of its own, whose handle() and failed()
// do what the running case set in SyncJobSteps.
export class RecordingJob extends Job<RecordingJobPayload>
{
    public async handle(): Promise<void>
    {
        await SyncJobSteps.runHandle({ jobName: "RecordingJob", payload: this.payload, context: this.context });
    }

    public override async failed(error: unknown): Promise<void>
    {
        await SyncJobSteps.runFailedHook({ jobName: "RecordingJob", payload: this.payload, context: this.context, error: error });
    }
}
