import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import type { JobClass } from "#voltis/modules/Job/Types/JobClass";
import { FrameworkJobQueue } from "#voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import type { QueueOptions } from "#voltis/modules/Queue/Types/QueueOptions";

/** One job a framework module handed the framework job queue. */
export type RecordedFrameworkPush = {
    /**
     * Which of the queue's two routes the push took: `push()`, onto the
     * framework's own `voltis` queue, or `pushToApplicationQueue()`, onto
     * a queue of the application's.
     */
    readonly route: "framework-queue" | "application-queue";

    /** The job's class name, read from its `displayName`. */
    readonly jobName: string;

    /** The job's class, for a case that runs the job it was handed. */
    readonly jobClass: JobClass;

    readonly payload: unknown;

    /** The options the push was given, or `null` when it was given none. */
    readonly options: QueueOptions | null;
};

/**
 * A framework job queue that records each job a framework module hands
 * it, in order, and queues nothing. It schedules nothing either: a case
 * about a module's schedule boots the real Queue module instead.
 *
 * A container holds one `FrameworkJobQueue`, so a suite registers one
 * recording queue and hands it to every module it wires.
 */
export class RecordingFrameworkJobQueue
{
    public static readonly displayName: string = "RecordingFrameworkJobQueue";

    public readonly queue: FrameworkJobQueue;

    private readonly recordedPushes: RecordedFrameworkPush[] = [];

    public constructor()
    {
        this.queue = new FrameworkJobQueue({
            push: async (job, payload, options) =>
            {
                this.recordPush("framework-queue", job, payload, options);
            },
            pushToApplicationQueue: async (job, payload, options) =>
            {
                this.recordPush("application-queue", job, payload, options);
            },
            schedule: () =>
            {
                throw new Error("RecordingFrameworkJobQueue records pushes only, and schedules nothing.");
            },
        });
    }

    /** Every job handed to the queue so far, in order. */
    public get pushes(): readonly RecordedFrameworkPush[]
    {
        return [...this.recordedPushes];
    }

    /** Forgets every push recorded so far, for a case that reads only what one call queues. */
    public forgetPushes(): void
    {
        this.recordedPushes.length = 0;
    }

    /** Registers the queue on `container` under the type name the Queue module registers it under. */
    public registerOn(container: ServiceContainer): void
    {
        container.registerFrameworkSingleton(FrameworkJobQueue, this.queue, "FrameworkJobQueue");
    }

    private recordPush(route: RecordedFrameworkPush["route"], job: JobClass, payload: unknown, options: QueueOptions | undefined): void
    {
        this.recordedPushes.push({
            route: route,
            jobName: readConstructorName(job),
            jobClass: job,
            payload: payload,
            options: options ?? null,
        });
    }
}
