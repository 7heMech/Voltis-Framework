import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import { ScheduledJob } from "@voltis/modules/Queue/Scheduling/ScheduledJob";
import type { ScheduleEntryDeclarer } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntryDeclarer";
import type { QueueArguments } from "@voltis/modules/Queue/Types/QueueArguments";
import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";

/**
 * One module's schedule: where it declares the jobs the queue's workers
 * run on a timetable, in its `schedule()` hook.
 *
 * ```ts
 * public override schedule(schedule: Schedule): void
 * {
 *     schedule.job(SyncCalendarJob).everyFiveMinutes();
 *     schedule.job(SendDigestJob, { audience: "subscribers" }, { queue: "mail" }).dailyAt("09:00");
 * }
 * ```
 *
 * `job()` takes what a `queue()` call takes: the job class, its payload,
 * then its options. Everything is checked at boot, so a job a worker could
 * not find or a payload the queue could not carry fails the boot, never a
 * run. The same job with another payload is another entry.
 *
 * Every worker of the entry's queue connection arms each entry, and only
 * one of them queues each run. A run that came due while no worker was
 * running is queued once when a worker next starts, the most recent one
 * only. An entry on a connection no worker serves, a sync connection,
 * never runs.
 */
export class Schedule
{
    public static readonly displayName: string = "Schedule";

    public constructor(private readonly declareEntry: ScheduleEntryDeclarer) {}

    /** Declares that `job` runs on a timetable, which the builder it hands back is given. */
    public job<PayloadType>(job: JobClass<PayloadType>, ...queueArguments: QueueArguments<PayloadType>): ScheduledJob
    {
        const [payload, options] = queueArguments as unknown as readonly [unknown?, QueueOptions?];

        return new ScheduledJob(this.declareEntry(job, payload, options));
    }
}
