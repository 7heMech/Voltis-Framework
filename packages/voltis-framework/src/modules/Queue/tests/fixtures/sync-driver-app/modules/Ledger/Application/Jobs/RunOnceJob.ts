import { Job } from "../../../../shared/Application/Jobs/Job";
import { SyncJobSteps } from "../Services/SyncJobSteps";

// A job that must start at most once, whose handle() and failed() do what
// the running case set in SyncJobSteps.
export class RunOnceJob extends Job<null>
{
    public static override readonly runOnce: boolean = true;

    public async handle(): Promise<void>
    {
        await SyncJobSteps.runHandle({ jobName: "RunOnceJob", payload: this.payload, context: this.context });
    }

    public override async failed(error: unknown): Promise<void>
    {
        await SyncJobSteps.runFailedHook({ jobName: "RunOnceJob", payload: this.payload, context: this.context, error: error });
    }
}
