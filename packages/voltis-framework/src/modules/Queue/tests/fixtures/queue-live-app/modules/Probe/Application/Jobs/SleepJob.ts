import { Job } from "@voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Sleeps for `sleepMs`, or until its signal aborts, and notes which with the signal's reason. */
export class SleepJob extends Job<ProbeJobPayload & { readonly sleepMs: number }>
{
    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "SleepJob", started: true, attempt: this.context.attempt });

        const { promise: woken, resolve: wake } = Promise.withResolvers<void>();
        const timer = setTimeout(wake, this.payload.sleepMs);

        this.context.signal.addEventListener("abort", function()
        {
            clearTimeout(timer);
            wake();
        }, { once: true });

        await woken;

        ProbeNotes.write(this.payload.noteFile, {
            job: "SleepJob",
            aborted: this.context.signal.aborted,
            reason: this.context.signal.aborted ? String(this.context.signal.reason) : null,
        });
    }
}
