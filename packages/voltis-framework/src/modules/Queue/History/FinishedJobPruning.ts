import type { OldestFinishedJobReader } from "#voltis/modules/Queue/History/Types/OldestFinishedJobReader";
import type { QueueSettings } from "#voltis/modules/Queue/QueueSettings";

/**
 * What the framework's prune job and a starting worker share: how to tell
 * that pruning finished jobs has stopped keeping up. Pruning runs as a
 * scheduled job, so it stops when that job keeps failing, or when no
 * worker runs for the connection. Either way the finished jobs table
 * grows, and the oldest row in it shows it.
 */
export class FinishedJobPruning
{
    public static readonly displayName: string = "FinishedJobPruning";

    /**
     * How far past `finishedJobs.retention` the oldest finished job may be
     * before pruning counts as fallen behind: two of the prune job's hourly
     * runs, so one late or failed run is not reported.
     */
    public static readonly FALLEN_BEHIND_MARGIN_MS: number = 2 * 60 * 60 * 1000;

    public static readonly FALLEN_BEHIND_MESSAGE: string =
        "The oldest finished job is well past `finishedJobs.retention`, so pruning the finished jobs table has " +
        "not been keeping up: the framework's prune job has been failing, or no worker has been running for this " +
        "queue connection. Look for PruneFinishedJobsJob in `queue:failed`, and at its last run in `queue:stats`.";

    /**
     * How far the oldest finished job is past the point where pruning counts
     * as fallen behind, in milliseconds, or `null` when pruning is keeping up
     * or no finished job is kept.
     */
    public static async overdueByMs(history: OldestFinishedJobReader, settings: QueueSettings): Promise<number | null>
    {
        const oldestAgeMs = await history.oldestFinishedJobAgeMs();

        if (oldestAgeMs === null)
        {
            return null;
        }

        const overdueByMs = oldestAgeMs - settings.finishedJobRetentionMs - FinishedJobPruning.FALLEN_BEHIND_MARGIN_MS;

        return overdueByMs > 0 ? overdueByMs : null;
    }
}
