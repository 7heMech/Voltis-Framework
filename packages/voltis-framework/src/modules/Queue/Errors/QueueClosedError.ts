import type { QueuedWorkKind } from "@voltis/modules/Job/Types/QueuedWorkKind";
import { QueueError } from "@voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown when a job, or a delivery to a queued listener, is queued after
 * the Queue module has shut down. Modules' and the app's shutdown hooks
 * run before that and can still queue; anything later comes from work
 * that outlived the shutdown.
 */
export class QueueClosedError extends QueueError
{
    public static override readonly displayName: string = "QueueClosedError";

    public override readonly code = "queue-closed" as const;

    /** The job's or the queued listener's class, read minification-safely. */
    public readonly className: string;

    /** Whether a job or a delivery to a queued listener was refused. */
    public readonly kind: QueuedWorkKind;

    public constructor(className: string, kind: QueuedWorkKind, options?: { cause?: unknown })
    {
        super(
            `${QueueClosedError.describeWork(className, kind)} cannot be queued: the application has shut down its ` +
            "queue. Await the work that queues jobs and dispatches events before the application shuts down, or " +
            "queue them from a module's shutdown() hook.",
            options
        );
        this.name = "QueueClosedError";
        this.className = className;
        this.kind = kind;
    }

    private static describeWork(className: string, kind: QueuedWorkKind): string
    {
        switch (kind)
        {
            case "job":
            case "framework":
                return `Job '${className}'`;
            case "listener":
                return `A delivery to the queued listener '${className}'`;
        }
    }
}
