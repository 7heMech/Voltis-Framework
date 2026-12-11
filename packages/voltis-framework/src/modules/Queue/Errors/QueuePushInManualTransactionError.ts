import type { QueuedWorkKind } from "#voltis/modules/Job/Types/QueuedWorkKind";
import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown when a job, or a delivery to a queued listener, is queued while
 * a `beginTransaction()` handle is open anywhere in the request. Queued
 * work exists only if every transaction around the call stands, and a
 * handle is not ambient, so nothing can tell whether the calling code is
 * part of it. Work running at once could also block on the handle's
 * locks, with nothing able to detect it.
 */
export class QueuePushInManualTransactionError extends QueueError
{
    public static override readonly displayName: string = "QueuePushInManualTransactionError";

    public override readonly code = "queue-push-in-manual-transaction" as const;

    /** The job's or the queued listener's class, read minification-safely. */
    public readonly className: string;

    /** Whether a job or a delivery to a queued listener was refused. */
    public readonly kind: QueuedWorkKind;

    public constructor(className: string, kind: QueuedWorkKind, options?: { cause?: unknown })
    {
        super(
            `${QueuePushInManualTransactionError.describeWork(className, kind)} cannot be queued while a ` +
            "beginTransaction() handle is open in the request: nothing can tell whether it should stand or fall " +
            "with it. Settle the handle first, or use db().transaction(...), whose queued work stands or falls " +
            "with it.",
            options
        );
        this.name = "QueuePushInManualTransactionError";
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
