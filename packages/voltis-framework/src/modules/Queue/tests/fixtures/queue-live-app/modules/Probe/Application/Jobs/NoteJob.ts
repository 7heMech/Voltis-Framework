import { Job } from "@voltis/modules/Application/Job";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Notes its label and where it ran, then finishes. */
export class NoteJob extends Job<ProbeJobPayload & { readonly label: string }>
{
    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            job: "NoteJob",
            label: this.payload.label,
            attempt: this.context.attempt,
            jobId: this.context.jobId,
            queue: this.context.queue,
        });
    }
}
