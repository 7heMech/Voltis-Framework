import { Job } from "#voltis/modules/Application/Job";
import { HugeRetryJobExceptionHandler } from "./Exceptions/HugeRetryJobExceptionHandler";
import { ProbeNotes } from "../Services/ProbeNotes";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Fails, and its handler asks for a retry no queue can store; its hook notes the error it was given. */
export class HugeRetryJob extends Job<ProbeJobPayload>
{
    public static override maxAttempts = 3;
    public static override exceptionHandler = HugeRetryJobExceptionHandler;

    public async handle(): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, { job: "HugeRetryJob", attempt: this.context.attempt });
        throw new Error("fails so its handler can ask for a retry");
    }

    public override async failed(error: unknown): Promise<void>
    {
        ProbeNotes.write(this.payload.noteFile, {
            hook: "failed",
            job: "HugeRetryJob",
            error: error instanceof Error ? error.message : String(error),
        });
    }
}
