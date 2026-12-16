import { Job } from "#voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Starts a timer that throws once `throwAfterMs` has passed, outside the
 * job's awaited code, so the throw is an uncaught exception in the worker's
 * process. Meanwhile it sleeps for `sleepMs`, or until its signal aborts,
 * and notes which, as `SleepJob` does. Its first attempt alone sets the
 * timer, so the attempt that reclaims it later runs to its end.
 */
export class ThrowsFromTimerJob extends Job<ProbeJobPayload & { readonly sleepMs: number; readonly throwAfterMs: number }>
{
    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "ThrowsFromTimerJob", started: true, attempt: this.context.attempt });

        if (this.context.attempt === 1)
        {
            setTimeout(() =>
            {
                throw new Error("probe: thrown from a timer while the job runs");
            }, this.payload.throwAfterMs);
        }

        const { promise: woken, resolve: wake } = Promise.withResolvers<void>();
        const timer = setTimeout(wake, this.payload.sleepMs);

        this.context.signal.addEventListener("abort", function()
        {
            clearTimeout(timer);
            wake();
        }, { once: true });

        await woken;

        ProbeNotes.write(this.payload.noteFile, {
            job: "ThrowsFromTimerJob",
            aborted: this.context.signal.aborted,
            attempt: this.context.attempt,
        });
    }
}
