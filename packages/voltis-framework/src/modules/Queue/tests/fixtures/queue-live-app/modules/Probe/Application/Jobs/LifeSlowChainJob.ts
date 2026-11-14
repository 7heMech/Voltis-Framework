import { Job } from "@voltis/modules/Application/Job";
import { LifeSlowChainJobExceptionHandler } from "./Exceptions/LifeSlowChainJobExceptionHandler";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/**
 * Throws at once, into an exception handler that takes a while to fail
 * it; its `failed()` hook notes that it ran, and whether the signal it was
 * given had already fired.
 */
export class LifeSlowChainJob extends Job<ProbeJobPayload>
{
    public static override exceptionHandler = LifeSlowChainJobExceptionHandler;

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "LifeSlowChainJob", started: true });
        throw new Error("fails into a slow exception handler");
    }

    public override async failed(error: unknown): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "LifeSlowChainJob",
            error: error instanceof Error ? error.message : String(error),
            signalAborted: this.context.signal.aborted,
        });
    }
}
