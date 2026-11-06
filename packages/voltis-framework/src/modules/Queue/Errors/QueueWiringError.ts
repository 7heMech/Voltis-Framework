import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";
import type { QueueWiringReason } from "@voltis/modules/Queue/Types/QueueWiringReason";

/**
 * The queue's wiring with the job runtime is wrong: a job was queued on a sync
 * connection before the job runtime was connected, or the one-shot connection
 * was made twice.
 */
export class QueueWiringError extends QueueError
{
    public static override readonly displayName: string = "QueueWiringError";

    public override readonly code = "queue-wiring" as const;

    public readonly reason: QueueWiringReason;

    public constructor(reason: QueueWiringReason, options?: { cause?: unknown })
    {
        super(QueueWiringError.messageFor(reason), options);
        this.name = "QueueWiringError";
        this.reason = reason;
    }

    private static messageFor(reason: QueueWiringReason): string
    {
        switch (reason)
        {
            case "job-kernel-not-connected":
                return "A job was queued on a sync connection before the job runtime was connected. The Queue " +
                    "module connects it when framework modules boot, so a job can be queued from a userland " +
                    "module's boot() hook onwards, and not from a register() hook.";
            case "job-kernel-already-connected":
                return "The queue was connected to the job runtime twice. The Queue module connects it once per " +
                    "boot.";
        }
    }
}
