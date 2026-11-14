import { Job } from "@voltis/modules/Application/Job";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Ignores its signal for three seconds past its one-second timeout, then blocks the thread for ever. */
export class LeftoverSpinJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 1;
    public static override timeout = Duration.ofSeconds(1);

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "LeftoverSpinJob", started: true });
        await Bun.sleep(3_000);
        ProbeNotes.write(this.payload.noteFile, { job: "LeftoverSpinJob", spinning: true });
        ProbeNotes.spinForever();
    }
}
