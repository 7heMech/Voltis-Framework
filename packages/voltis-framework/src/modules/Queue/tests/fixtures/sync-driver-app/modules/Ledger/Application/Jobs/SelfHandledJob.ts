import { Job } from "../../../../shared/Application/Jobs/Job";
import { SyncJobSteps } from "../Services/SyncJobSteps";
import { SelfHandledJobExceptionHandler } from "./Exceptions/SelfHandledJobExceptionHandler";

// A job with an exception handler of its own, which gets first chance at
// its failure. Its handle(), failed() and handler do what the running
// case set in SyncJobSteps.
export class SelfHandledJob extends Job<null>
{
    public static override readonly exceptionHandler = SelfHandledJobExceptionHandler;

    public async handle(): Promise<void>
    {
        await SyncJobSteps.runHandle({ jobName: "SelfHandledJob", payload: this.payload, context: this.context });
    }

    public override async failed(error: unknown): Promise<void>
    {
        await SyncJobSteps.runFailedHook({ jobName: "SelfHandledJob", payload: this.payload, context: this.context, error: error });
    }
}
