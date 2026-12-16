import type { JobClass } from "#voltis/modules/Job/Types/JobClass";
import { getGlobalQueueManager, setGlobalQueueManager } from "#voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import type { QueueManager } from "#voltis/modules/Queue/QueueManager";
import type { QueueArguments } from "#voltis/modules/Queue/Types/QueueArguments";

/**
 * Static facade for queueing jobs, a thin proxy over the application's
 * `QueueManager`, for code with no base class or constructor to reach it
 * through — a route closure, glue code:
 *
 *   ```ts
 *   await Queue.push(ProcessScratchpadJob, { scratchpadId: id });
 *   ```
 *
 * A class with a base offers `this.queue()`, and code the container builds can
 * inject `QueueManager`. Every path reaches the same manager, so a push behaves
 * the same whichever is used.
 *
 * Bound once at boot inside `QueueFrameworkModule.register`; tests can rebind
 * with `Queue.bind(...)`.
 */
export abstract class Queue
{
    public static readonly displayName: string = "Queue";

    /** Queues `job`; see `QueueManager.push()`. */
    public static async push<PayloadType>(
        job: JobClass<PayloadType>,
        ...queueArguments: QueueArguments<PayloadType>
    ): Promise<void>
    {
        await getGlobalQueueManager().push(job, ...queueArguments);
    }

    /**
     * Binds the manager the facade delegates to. The Queue module binds it at
     * boot; tests may bind their own.
     */
    public static bind(manager: QueueManager): void
    {
        setGlobalQueueManager(manager);
    }

    /** Returns the bound manager: an escape hatch. */
    public static current(): QueueManager
    {
        return getGlobalQueueManager();
    }

    // TODO: fake() — for an application's own tests, a manager that records
    // what is queued instead of running or storing it, with typed assertions
    // over what it recorded.
}
