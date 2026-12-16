import { Job } from "#voltis/modules/Application/Job";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Takes 400 ms of its one-second timeout, then returns. */
export class QuickFinishJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 1;
    public static override timeout = Duration.ofSeconds(1);

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "QuickFinishJob", started: true });
        await Bun.sleep(400);
        ProbeNotes.write(this.payload.noteFile, { job: "QuickFinishJob", returned: true });
    }
}
