import { Job } from "#voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Waits for `sleepMs`, or until its signal aborts, and notes which. Its
 * `failed()` hook notes the error it was given and that error's reason, so
 * a case can see why a drain failed it.
 */
export class LifeSignalJob extends Job<ProbeJobPayload & { readonly sleepMs: number }>
{
    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "LifeSignalJob", started: true, attempt: this.context.attempt });

        const { promise: woken, resolve: wake } = Promise.withResolvers<void>();
        const timer = setTimeout(wake, this.payload.sleepMs);

        this.context.signal.addEventListener("abort", function()
        {
            clearTimeout(timer);
            wake();
        }, { once: true });

        await woken;

        ProbeNotes.write(this.payload.noteFile, { job: "LifeSignalJob", woke: true, aborted: this.context.signal.aborted });
    }

    public override async failed(error: unknown): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "LifeSignalJob",
            error: error instanceof Error ? error.name : String(error),
            reason: (error as { readonly reason?: unknown }).reason ?? null,
            message: error instanceof Error ? error.message : null,
        });
    }
}
