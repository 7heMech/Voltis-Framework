import { Job } from "#voltis/modules/Application/Job";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** What a `ThreadCeilingTimeoutJob` does: how long it works, and whether it then fails into its hook. */
export type ThreadCeilingTimeoutJobPayload = ProbeJobPayload & {
    readonly workMs: number;
    readonly failsIntoHook: boolean;
};

/**
 * Declares the longest timeout a job may have, the timer ceiling of
 * 2,147,483,647 milliseconds (2^31 - 1), so its deadline on the lease
 * thread, the timeout plus the thread's grace period, is longer than one
 * timer can wait. It works for `workMs`, then notes whether its signal had
 * fired. With `failsIntoHook` it then fails into a `failed()` hook that
 * works as long, under the same timeout, and notes when it starts and ends.
 */
export class ThreadCeilingTimeoutJob extends Job<ThreadCeilingTimeoutJobPayload>
{
    public static override maxAttempts = 1;
    public static override timeout = Duration.ofMilliseconds(2_147_483_647);

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            job: "ThreadCeilingTimeoutJob",
            started: true,
            failsIntoHook: this.payload.failsIntoHook,
        });
        await Bun.sleep(this.payload.workMs);
        ProbeNotes.write(this.payload.noteFile, {
            job: "ThreadCeilingTimeoutJob",
            worked: true,
            failsIntoHook: this.payload.failsIntoHook,
            aborted: this.context.signal.aborted,
        });

        if (this.payload.failsIntoHook)
        {
            throw new Error("fails into its failed() hook");
        }
    }

    public override async failed(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "ThreadCeilingTimeoutJob", hook: "started" });
        await Bun.sleep(this.payload.workMs);
        ProbeNotes.write(this.payload.noteFile, { job: "ThreadCeilingTimeoutJob", hook: "finished" });
    }
}
