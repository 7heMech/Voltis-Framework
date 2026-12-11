import { Job } from "#voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** One attempt that sleeps for a minute, for a case to kill its worker in; its hook notes what it was given. */
export class LastAttemptJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 1;

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "LastAttemptJob", started: true });
        await Bun.sleep(60_000);
    }

    public override async failed(error: unknown): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "LastAttemptJob",
            error: error instanceof Error ? error.name : String(error),
            reason: (error as { readonly reason?: unknown }).reason ?? null,
            message: error instanceof Error ? error.message : null,
            attempt: this.context.attempt,
            maxAttempts: this.context.maxAttempts,
        });
    }
}
