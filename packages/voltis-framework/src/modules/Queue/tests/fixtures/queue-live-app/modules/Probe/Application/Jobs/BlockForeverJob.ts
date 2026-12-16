import { Job } from "#voltis/modules/Application/Job";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Blocks the main thread for ever, past its two-second timeout, so only its lease thread can end the worker. */
export class BlockForeverJob extends Job<ProbeJobPayload>
{
    public static override timeout = Duration.ofSeconds(2);

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "BlockForeverJob", started: true, attempt: this.context.attempt });
        ProbeNotes.spinForever();
    }
}
