import { existsSync } from "node:fs";

import { Job } from "@voltis/modules/Application/Job";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Notes when it was queued, as its context says, on every attempt, then
 * fails while its attempt is at most `failThroughAttempt` or while the file
 * `failWhileFileExists` names exists, and finishes otherwise.
 * `confidentialValue` is carried and never used, so a case can check that
 * nothing a worker logs repeats the payload.
 */
export class CmdQueuedAtJob extends Job<ProbeJobPayload & {
    readonly failThroughAttempt: number;
    readonly failWhileFileExists: string | null;
    readonly confidentialValue: string;
}>
{
    public static override maxAttempts = 3;
    public static override backoff = Backoff.fixed(Duration.ofMilliseconds(50));

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            job: "CmdQueuedAtJob",
            jobId: this.context.jobId,
            attempt: this.context.attempt,
            queuedAtMs: this.context.queuedAt.toEpochMilliseconds(),
        });

        const failsOnFlag = this.payload.failWhileFileExists !== null && existsSync(this.payload.failWhileFileExists);

        if (this.context.attempt <= this.payload.failThroughAttempt || failsOnFlag)
        {
            throw new Error(`CmdQueuedAtJob fails on attempt ${this.context.attempt}`);
        }
    }
}
