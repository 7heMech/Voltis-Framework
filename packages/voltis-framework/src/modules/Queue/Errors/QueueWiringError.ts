import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";
import type { QueueWiringReason } from "@voltis/modules/Queue/Types/QueueWiringReason";

/**
 * The queue's own wiring is wrong: a job was queued on a sync connection
 * before the job runtime was connected, a one-shot connection was made
 * twice (the job runtime, or the handle for the framework's own jobs), or
 * the schedule was read before the boot had fixed it.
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
                    "module connects it when the framework modules boot, which is before any userland module's " +
                    "register() hook runs, so only code that runs earlier, such as a userland module's config() " +
                    "hook, can queue a job too soon. Queue it from a register() hook, a boot() hook or later.";
            case "job-kernel-already-connected":
                return "The queue was connected to the job runtime twice. The Queue module connects it once per " +
                    "boot.";
            case "framework-jobs-already-connected":
                return "The queue was asked twice for the handle that queues and schedules the framework's own " +
                    "jobs. The Queue module takes it once per boot, so nothing an application runs can queue one " +
                    "of them.";
            case "schedule-registration-already-opened":
                return "The queue's schedule registration was opened twice. The application's kernel opens it once " +
                    "per boot, to run every module's schedule() hook; schedules are declared there and nowhere else.";
            case "schedule-registration-not-closed":
                return "The queue's schedule was read before every module had declared its entries. It is fixed " +
                    "once the application's kernel has run every module's schedule() hook, so it can be read from " +
                    "a userland module's boot() hook onwards.";
        }
    }
}
