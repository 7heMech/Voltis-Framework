import { Job } from "#voltis/modules/Application/Job";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Sleeps for `sleepMs` whatever its signal says, under `LeaseLost.Fail`; its hook notes the error and its reason. */
export class StubbornSleepJob extends Job<ProbeJobPayload & { readonly sleepMs: number }>
{
    public static override onLeaseLost = LeaseLost.Fail;

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "StubbornSleepJob", started: true });
        await Bun.sleep(this.payload.sleepMs);
        ProbeNotes.write(this.payload.noteFile, { job: "StubbornSleepJob", finished: true });
    }

    public override async failed(error: unknown): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "StubbornSleepJob",
            error: error instanceof Error ? error.name : String(error),
            reason: (error as { readonly reason?: unknown }).reason ?? null,
        });
    }
}
