import { Job } from "#voltis/modules/Application/Job";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Ignores its signal for 15 seconds past its one-second timeout without
 * blocking the thread, so its code outlives the worker's ten-second wait
 * for leftover work.
 */
export class OutlivesWaitJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 1;
    public static override timeout = Duration.ofSeconds(1);

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "OutlivesWaitJob", started: true });
        await Bun.sleep(15_000);
        ProbeNotes.write(this.payload.noteFile, { job: "OutlivesWaitJob", leftoverDone: true });
    }
}
