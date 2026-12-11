import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";
import type { ScheduleDefinitionReason } from "#voltis/modules/Queue/Scheduling/Types/ScheduleDefinitionReason";

/**
 * Thrown at boot when a schedule entry is declared wrongly: `reason` says
 * how, and the message names what declared it and the job. A schedule is
 * fixed once the application has booted, so a mistake fails the boot
 * rather than a run months later.
 */
export class ScheduleDefinitionError extends QueueError
{
    public static override readonly displayName: string = "ScheduleDefinitionError";

    public override readonly code = "queue-schedule-definition" as const;

    public readonly reason: ScheduleDefinitionReason;

    /** What declared the entry: a module's file, or the framework. */
    public readonly declaredBy: string;

    public constructor(reason: ScheduleDefinitionReason, declaredBy: string, detail: string, options?: { cause?: unknown })
    {
        super(`${declaredBy} declared a schedule the queue refuses: ${detail}`, options);
        this.name = "ScheduleDefinitionError";
        this.reason = reason;
        this.declaredBy = declaredBy;
    }
}
