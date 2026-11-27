import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import type { Schedule } from "@voltis/modules/Queue/Scheduling/Schedule";
import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";

/**
 * The queue manager's routines a `FrameworkJobQueue` calls, one per
 * method, named for the method that calls it.
 */
export type FrameworkJobQueueRoutines = {
    readonly push: (job: JobClass, payload: unknown, options: QueueOptions | undefined) => Promise<void>;
    readonly pushToApplicationQueue: (job: JobClass, payload: unknown, options: QueueOptions | undefined) => Promise<void>;
    readonly schedule: (declaredBy: string) => Schedule;
};
