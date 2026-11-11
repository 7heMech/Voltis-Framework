import { Job } from "@voltis/modules/Application/Job";
import { FailJobExceptionHandler } from "./Exceptions/FailJobExceptionHandler";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Blocks its thread for `spinMs` on its first attempt, long enough for a
 * case to hand its row to another worker, then fails through a handler that
 * fails it with attempts left; any later attempt finishes. Its hook notes
 * that it ran, which it must not on the worker that lost the lease.
 */
export class FailsWhileLeaseLostJob extends Job<ProbeJobPayload & { readonly spinMs: number }>
{
    public static override maxAttempts = 3;
    public static override exceptionHandler = FailJobExceptionHandler;

    public async handle(): Promise<void>
    {
        if (this.context.attempt === 1)
        {
            ProbeNotes.write(this.payload.noteFile, { job: "FailsWhileLeaseLostJob", spinning: true, attempt: 1 });
            ProbeNotes.spin(this.payload.spinMs);
            throw new Error("fails on its first attempt");
        }

        ProbeNotes.write(this.payload.noteFile, { job: "FailsWhileLeaseLostJob", finished: true, attempt: this.context.attempt });
    }

    public override async failed(error: unknown): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "FailsWhileLeaseLostJob",
            error: error instanceof Error ? error.message : String(error),
        });
    }
}
