import { Job } from "@voltis/modules/Application/Job";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Outlives the worker's wait as `OutlivesWaitJob` does, and asks the
 * module's `shutdown()` to block the thread, so the worker's exit is what
 * hangs.
 */
export class BlocksAtExitJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 1;
    public static override timeout = Duration.ofSeconds(1);

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "BlocksAtExitJob", started: true });
        ProbeNotes.requestBlockAtShutdown(this.payload.noteFile);
        await Bun.sleep(60_000);
    }
}
