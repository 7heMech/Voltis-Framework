import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import type { Schedule } from "@voltis/modules/Queue/Scheduling/Schedule";
import type { FrameworkJobQueueRoutines } from "@voltis/modules/Queue/Types/FrameworkJobQueueRoutines";
import type { QueueArguments } from "@voltis/modules/Queue/Types/QueueArguments";
import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";

/**
 * Queues and schedules the framework's own jobs, for framework code alone.
 * `QueueManager.connectFrameworkJobs()` hands it out once per boot, to the
 * Queue module's `register()`, which registers it on the container for
 * other framework modules (typeName `FrameworkJobQueue`), and refuses a
 * second request, so an application's code, which runs later, cannot
 * obtain it from the manager. Nothing an
 * application reaches the queue through queues one of these jobs: not the
 * `Queue` facade, the `queue()` helper, the bases' `queue()`, nor an
 * injected `QueueManager`.
 *
 * A job is found by the key it is registered under in the framework job
 * registry, since the framework's classes are not scanned, and always goes
 * on the framework's own queue, which every worker serves. It is otherwise
 * queued as any job is: checked first, and standing or falling with the
 * transactions around the call.
 *
 * Not exported from the module's barrel: it is the framework's.
 */
export class FrameworkJobQueue
{
    public static readonly displayName: string = "FrameworkJobQueue";

    public constructor(private readonly routines: FrameworkJobQueueRoutines) {}

    /** Queues one of the framework's own jobs, as `QueueManager.push()` queues an application's. */
    public async push<PayloadType>(
        job: JobClass<PayloadType>,
        ...queueArguments: QueueArguments<PayloadType>
    ): Promise<void>
    {
        const [payload, options] = queueArguments as unknown as readonly [unknown?, QueueOptions?];

        await this.routines.push(job as JobClass, payload, options);
    }

    /**
     * The schedule the framework declares its own entries on, with the
     * builder a module's `schedule()` hook gets. Each entry queues one of
     * the framework's own jobs. `declaredBy` names the declaring module in
     * a refusal. Entries are declared before the kernel closes
     * registration: from a framework module's `register()` or `boot()`.
     */
    public schedule(declaredBy: string): Schedule
    {
        return this.routines.schedule(declaredBy);
    }
}
