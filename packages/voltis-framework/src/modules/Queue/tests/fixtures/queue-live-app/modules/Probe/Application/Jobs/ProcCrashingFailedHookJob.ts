import { Job } from "#voltis/modules/Application/Job";
import { JobWorkerLostError } from "#voltis/modules/Job/Errors/JobWorkerLostError";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Fails its one attempt, and its `failed()` hook then kills its own worker
 * process with SIGKILL, after noting that it ran but before the worker can
 * record the failure. A worker that reclaims the job finds its attempts
 * used, fails it without running it and runs the hook again, with
 * `JobWorkerLostError`, which the hook notes and lets the worker record.
 */
export class ProcCrashingFailedHookJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 1;

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "ProcCrashingFailedHookJob", started: true, attempt: this.context.attempt });

        throw new Error("fails into a failed() hook that kills its worker");
    }

    public override async failed(error: unknown): Promise<void>
    {
        const isWorkerLoss = error instanceof JobWorkerLostError;

        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "ProcCrashingFailedHookJob",
            isWorkerLoss: isWorkerLoss,
            reason: isWorkerLoss ? error.reason : null,
            message: error instanceof Error ? error.message : String(error),
        });

        // Only the hook for the job's own failure kills its process: the
        // one a reclaiming worker runs returns, so that worker records it.
        if (isWorkerLoss === false)
        {
            process.kill(process.pid, "SIGKILL");
        }
    }
}
