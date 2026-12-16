import { DeliverQueuedMailJob } from "#voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailJob";

/**
 * One of the framework's own jobs: it builds and sends a queued mail that
 * has one attempt, which is every queued mail that does not ask for more.
 *
 * It runs once: a failed attempt, a lost worker or a lapsed lease ends
 * the job in the failed jobs table, and nothing runs it again. So a
 * queued mail is never sent twice by default. Whether running twice is
 * safe is a job class's to declare, never a call's, which is why a mail
 * with retries is carried by another job.
 *
 * Because the queue cannot tell whether such a mail was sent before it
 * failed, `queue:retry` leaves it alone unless it is given `--force`.
 */
export class DeliverQueuedMailOnceJob extends DeliverQueuedMailJob
{
    public static override readonly displayName: string = "DeliverQueuedMailOnceJob";

    public static override readonly runOnce: boolean = true;
}
