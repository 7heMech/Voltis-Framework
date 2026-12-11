import { Job } from "#voltis/modules/Application/Job";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Blocks the main thread for ever on its first attempt, past its two-second
 * timeout, so only the lease thread can end the worker running it. Any later
 * attempt, on the worker that reclaims the job once its lease has lapsed,
 * notes where it ran and finishes.
 */
export class ThreadBlocksFirstAttemptJob extends Job<ProbeJobPayload>
{
    public static override timeout = Duration.ofSeconds(2);

    public async handle(): Promise<void>
    {
        if (this.context.attempt === 1)
        {
            ProbeNotes.write(this.payload.noteFile, { job: "ThreadBlocksFirstAttemptJob", started: true, attempt: 1 });
            ProbeNotes.spinForever();
        }

        ProbeNotes.write(this.payload.noteFile, {
            job: "ThreadBlocksFirstAttemptJob",
            finished: true,
            attempt: this.context.attempt,
        });
    }
}
