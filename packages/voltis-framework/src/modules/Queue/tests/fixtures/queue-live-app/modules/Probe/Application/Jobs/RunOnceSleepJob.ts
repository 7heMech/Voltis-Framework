import { Job } from "#voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** A `runOnce` job that sleeps for a minute once started; its hook notes the reason it was given. */
export class RunOnceSleepJob extends Job<ProbeJobPayload>
{
    public static override runOnce = true;

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "RunOnceSleepJob", started: true });
        await Bun.sleep(60_000);
    }

    public override async failed(error: unknown): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "RunOnceSleepJob",
            reason: (error as { readonly reason?: unknown }).reason ?? null,
        });
    }
}
