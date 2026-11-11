import { Job } from "@voltis/modules/Application/Job";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Fails both its attempts; its `failed()` hook notes the error it was given. */
export class AlwaysFailJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 2;
    public static override backoff = Backoff.fixed(Duration.ofMilliseconds(50));

    public async handle(): Promise<void>
    {
        throw new Error("always fails");
    }

    public override async failed(error: unknown): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "AlwaysFailJob",
            error: error instanceof Error ? error.message : String(error),
        });
    }
}
