import { Job } from "@voltis/modules/Application/Job";
import { DropJobExceptionHandler } from "./Exceptions/DropJobExceptionHandler";
import type { ProbeJobPayload } from "./ProbeJobPayload";

/** Throws, and its own handler drops it. */
export class DropJob extends Job<ProbeJobPayload>
{
    public static override exceptionHandler = DropJobExceptionHandler;

    public async handle(): Promise<void>
    {
        throw new Error("dropped on purpose");
    }
}
