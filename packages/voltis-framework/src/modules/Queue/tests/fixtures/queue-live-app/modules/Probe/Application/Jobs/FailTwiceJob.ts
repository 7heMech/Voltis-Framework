import { Job } from "@voltis/modules/Application/Job";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Fails its first two attempts, noting the error each saw from the one before, and finishes on its third. */
export class FailTwiceJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 3;
    public static override backoff = Backoff.fixed(Duration.ofMilliseconds(50));

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            job: "FailTwiceJob",
            attempt: this.context.attempt,
            previousError: this.context.previousErrorMessage,
        });

        if (this.context.attempt < 3)
        {
            throw new Error(`fails on attempt ${this.context.attempt}`);
        }
    }
}
