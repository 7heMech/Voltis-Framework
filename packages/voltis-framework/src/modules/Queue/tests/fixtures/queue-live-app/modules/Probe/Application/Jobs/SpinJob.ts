import { Job } from "#voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Blocks the main thread for `spinMs` with no `await`, then notes it. */
export class SpinJob extends Job<ProbeJobPayload & { readonly spinMs: number }>
{
    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "SpinJob", started: true, attempt: this.context.attempt });
        ProbeNotes.spin(this.payload.spinMs);
        ProbeNotes.write(this.payload.noteFile, { job: "SpinJob", spun: this.payload.spinMs });
    }
}
