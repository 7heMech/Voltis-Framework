import { Job } from "@voltis/modules/Application/Job";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { FinishedJobPruning } from "@voltis/modules/Queue/History/FinishedJobPruning";
import type { QueueManager } from "@voltis/modules/Queue/QueueManager";
import type { QueueSettings } from "@voltis/modules/Queue/QueueSettings";

/**
 * One of the framework's own jobs: it removes the history of finished jobs
 * older than `finishedJobs.retention` from the finished jobs table of the
 * queue connection it is queued on, which its context names. The Queue
 * module schedules it hourly on each database queue connection while
 * `finishedJobs.enabled` is on, so however many workers a connection has,
 * one of them prunes each hour.
 *
 * It gets one attempt: a prune removes everything due by its cutoff, so
 * the next run catches up on what a failed or interrupted one left. It
 * stops between chunks once its attempt is told to stop.
 */
export class PruneFinishedJobsJob extends Job
{
    public static override readonly displayName: string = "PruneFinishedJobsJob";

    public static override readonly maxAttempts: number = 1;

    /** Long enough for a large backlog, in chunks; what one run leaves, the next removes. */
    public static override readonly timeout: Duration = Duration.ofMinutes(10);

    public constructor(
        private readonly queues: QueueManager,
        private readonly settings: QueueSettings
    )
    {
        super();
    }

    public async handle(): Promise<void>
    {
        const connectionName = this.context.connection;
        const channel = log().channel("Queue");

        // The setting may have been turned off since this run was queued.
        if (this.settings.keepsFinishedJobs === false)
        {
            channel.debug("Finished jobs are no longer kept, so there is nothing to prune.", { connection: connectionName });

            return;
        }

        const history = await this.queues.jobHistoryFor(connectionName);
        const overdueByMs = await FinishedJobPruning.overdueByMs(history, this.settings);

        if (overdueByMs !== null)
        {
            channel.warn(FinishedJobPruning.FALLEN_BEHIND_MESSAGE, {
                connection: connectionName,
                oldestFinishedJobIsPastRetentionByMs: overdueByMs,
            });
        }

        const before = Clock.now().minus(Duration.ofMilliseconds(this.settings.finishedJobRetentionMs));
        const prunedCount = await history.prune(before, () => this.context.signal.aborted);

        channel.debug(`Pruned ${prunedCount} finished job(s) from the finished jobs table.`, {
            connection: connectionName,
        });
    }
}
