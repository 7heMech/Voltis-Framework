import { JobError } from "#voltis/modules/Job/Errors/JobError";
import type { QueuedClassRole } from "#voltis/modules/Job/Types/QueuedClassRole";

/**
 * Thrown when queued work names a class this process does not know — a
 * job, a queued listener, or the class of an event queued for one: it
 * moved or was renamed after the work was queued, or a worker still on
 * older code picked up work only newer code knows, which is why it counts
 * as an ordinary failed attempt and retries.
 */
export class JobClassNotFoundError extends JobError
{
    public static override readonly displayName: string = "JobClassNotFoundError";

    public override readonly code = "job-class-not-found" as const;

    public readonly classKey: string;

    /** The part the missing class plays: a job, a queued listener, or an event queued for one. */
    public readonly role: QueuedClassRole;

    public constructor(classKey: string, role: QueuedClassRole, options?: { cause?: unknown })
    {
        super(
            `No ${JobClassNotFoundError.describeRole(role)} is known for '${classKey}'. The class may have moved or ` +
            "been renamed since the work was queued, or this worker may be running older code than the process " +
            "that queued it.",
            options
        );
        this.name = "JobClassNotFoundError";
        this.classKey = classKey;
        this.role = role;
    }

    private static describeRole(role: QueuedClassRole): string
    {
        switch (role)
        {
            case "job":
                return "job class";
            case "listener":
                return "queued listener class";
            case "event":
                return "event class";
        }
    }
}
