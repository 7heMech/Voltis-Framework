import type { JobClass } from "#voltis/modules/Job/Types/JobClass";
import { getGlobalQueueManager, hasGlobalQueueManager } from "#voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import type { QueueArguments } from "#voltis/modules/Queue/Types/QueueArguments";

/**
 * The seam a base class's `queue()` goes through. Not a facade: no binding,
 * no helper, no container registration. It reaches the manager through the
 * Queue module's slot because a base class has no wiring path: the container
 * reads only a class's own constructor, so a base's dependencies would never
 * reach its subclasses.
 *
 * Base classes in other modules import it, so its runtime imports stop at the
 * slot accessor: the manager itself is named as a type only.
 *
 * With no manager bound, no application has booted, so nothing could run or
 * store a job: it is queued nowhere. That keeps a handler's unit test free of
 * any queue wiring, as `dispatch()` does for events. The `Queue` facade, by
 * contrast, fails loud when nothing is bound.
 */
export class QueueGateway
{
    public static readonly displayName: string = "QueueGateway";

    public static async push<PayloadType>(
        job: JobClass<PayloadType>,
        ...queueArguments: QueueArguments<PayloadType>
    ): Promise<void>
    {
        if (hasGlobalQueueManager() === false)
        {
            return;
        }

        await getGlobalQueueManager().push(job, ...queueArguments);
    }
}
