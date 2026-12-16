import { Job } from "#voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Fails its one attempt into a `failed()` hook that takes `hookMs`, noting when the hook starts and ends. */
export class SlowFailedHookJob extends Job<ProbeJobPayload & { readonly hookMs: number }>
{
    public static override maxAttempts = 1;

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "SlowFailedHookJob", started: true });
        throw new Error("fails into a slow hook");
    }

    public override async failed(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { hook: "started", job: "SlowFailedHookJob" });
        await Bun.sleep(this.payload.hookMs);
        ProbeNotes.write(this.payload.noteFile, { hook: "finished", job: "SlowFailedHookJob" });
    }
}
