import { Duration } from "#voltis/modules/DateTime/Duration";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { ScheduleEntry } from "#voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { MissedScheduledRun } from "#voltis/modules/Queue/Types/MissedScheduledRun";
import type { QueueSizeRow, QueueStatsSnapshot } from "#voltis/modules/Queue/Types/QueueStatsSnapshot";
import type { ScheduledRunRecord } from "#voltis/modules/Queue/Types/ScheduledRunRecord";

/**
 * What tells, from a queue connection's tables, that work on it is waiting
 * for a worker that is not running. Nothing records whether a worker is
 * running, so this reads what a running worker would have left behind:
 *
 * - An idle worker takes a ready job within one poll interval. Ready jobs
 *   that have waited well past it, while no job on the connection is
 *   running, mean no worker is taking jobs from their queue.
 * - A running worker queues each scheduled run as it comes due, and a
 *   starting worker queues the most recent run it missed. A run that came
 *   due a while ago and was not queued means no worker running this version
 *   of the application has been running for the connection since.
 */
export class UnservedWork
{
    public static readonly displayName: string = "UnservedWork";

    /**
     * How much longer than `worker.pollInterval` the oldest ready job may
     * wait, while no job on the connection is running, before no worker
     * counts as taking jobs from its queue. It leaves room for a worker
     * backing off through a database outage.
     */
    public static readonly READY_JOB_WAIT_MARGIN_MS: number = 60 * 1000;

    /**
     * How long after a scheduled run came due it may still be unqueued
     * before it counts as missed. It is longer than a job that blocks its
     * worker's thread can run by default (a five-minute timeout, then the
     * lease thread's grace period), since a blocked worker queues no run
     * until its thread is free.
     */
    public static readonly MISSED_RUN_MARGIN_MS: number = 10 * 60 * 1000;

    /**
     * The queues whose ready jobs no worker is taking: each one's oldest
     * ready job has waited longer than the poll interval and the margin, and
     * no job on the connection is running. The answer is empty whenever a
     * job is running, since a worker is then alive, though it may be busy or
     * serve other queues.
     */
    public static queuesNoWorkerTakesFrom(snapshot: QueueStatsSnapshot, pollIntervalMs: number): readonly QueueSizeRow[]
    {
        if (snapshot.running.length > 0)
        {
            return [];
        }

        const waitLimitMs = pollIntervalMs + UnservedWork.READY_JOB_WAIT_MARGIN_MS;

        return snapshot.queues.filter((queueSize) =>
        {
            return queueSize.oldestReadyWaitMs !== null && queueSize.oldestReadyWaitMs > waitLimitMs;
        });
    }

    /**
     * The entries whose most recent run, due at least the margin before
     * `now`, no worker has queued: the entry has no record, or its record is
     * of an earlier run. An unreadable record says nothing either way, so its
     * entry is left out.
     */
    public static missedScheduledRuns(
        entries: readonly ScheduleEntry[],
        runRecords: ReadonlyMap<string, ScheduledRunRecord>,
        now: Instant
    ): readonly MissedScheduledRun[]
    {
        const dueBy = now.minus(Duration.ofMilliseconds(UnservedWork.MISSED_RUN_MARGIN_MS));
        const missedRuns: MissedScheduledRun[] = [];

        for (const entry of entries)
        {
            const mostRecentRunDueAt = entry.occurrences.latestAtOrBefore(dueBy);
            const record = runRecords.get(entry.taskKey) ?? { state: "none" };

            if (mostRecentRunDueAt === null || record.state === "unreadable")
            {
                continue;
            }

            if (record.state === "none")
            {
                missedRuns.push({ state: "never-recorded", entry: entry });

                continue;
            }

            const firstMissedRunDueAt = entry.occurrences.nextAfter(record.lastRunDueAt);

            if (firstMissedRunDueAt !== null && firstMissedRunDueAt.isAfter(mostRecentRunDueAt) === false)
            {
                missedRuns.push({ state: "behind", entry: entry, firstMissedRunDueAt: firstMissedRunDueAt });
            }
        }

        return missedRuns;
    }
}
