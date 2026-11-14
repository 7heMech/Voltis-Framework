import type { Input } from "@voltis/modules/Console/Input/Input";
import { QueueHistoryCommand } from "@voltis/modules/Console/QueueControl/QueueHistoryCommand";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { DatabaseJobHistory } from "@voltis/modules/Queue/History/DatabaseJobHistory";
import { FinishedJobPruning } from "@voltis/modules/Queue/History/FinishedJobPruning";
import { UnservedWork } from "@voltis/modules/Queue/History/UnservedWork";
import type { QueueManager } from "@voltis/modules/Queue/QueueManager";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { MissedScheduledRun } from "@voltis/modules/Queue/Types/MissedScheduledRun";
import type { HeldJobRow, QueueSizeRow, QueueStatsSnapshot } from "@voltis/modules/Queue/Types/QueueStatsSnapshot";
import type { ScheduledRunRecord } from "@voltis/modules/Queue/Types/ScheduledRunRecord";

/**
 * Implements `voltis queue:stats`: what a database queue connection holds
 * right now, read from its tables. Per queue: how many jobs are ready,
 * delayed, running or held by a lapsed lease, and how long the oldest ready
 * job has waited, the figure that says when more workers are needed. Then
 * the jobs running now and for how long, the jobs whose workers were lost and
 * that no worker has reclaimed yet, and the failed jobs. Then the schedule
 * this connection's workers run, each entry with the last run a worker
 * queued and its next, and how old the oldest finished job is beside how
 * long finished jobs are kept, which shows whether pruning keeps up.
 *
 * It ends with a warning for each kind of work
 * that is waiting for a worker that is not running and so will not run
 * until one is started: ready jobs no worker is taking, scheduled runs no
 * worker has queued (`UnservedWork` describes how each is detected), and
 * scheduled jobs on a connection no worker can serve, which never run.
 * Each warning's headline shows even under `--quiet`; the lines under it,
 * naming the work and the command that starts a worker, do not.
 */
export class QueueStatsCommand extends QueueHistoryCommand
{
    public static override readonly displayName: string = "QueueStatsCommand";

    public static readonly signature = defineSignature("queue:stats")
        .option("connection", {
            description: "The queue connection to read, from config/queue.ts (default: the default connection)",
        });

    public static readonly description = "Show what a queue connection holds right now.";

    public async handle(input: Input<typeof QueueStatsCommand.signature>): Promise<number>
    {
        const { connectionName, history, queues } = await this.openHistory("queue:stats", input.option("connection"));
        const snapshot = await history.stats();
        const safeConnectionName = this.io.sanitise(connectionName);
        const now = Clock.now();
        const entries = queues.scheduleEntriesFor(connectionName);
        const runRecords = await history.scheduledRunRecords(entries.map((entry) => entry.taskKey));

        if (snapshot.queues.length === 0)
        {
            this.io.comment(`Queue connection '${safeConnectionName}' holds no jobs.`);
        }
        else
        {
            this.io.table(
                ["Queue", "Ready", "Delayed", "Running", "Lapsed", "Oldest ready job waiting"],
                snapshot.queues.map((queueSize) => this.queueRowOf(queueSize))
            );
        }

        if (snapshot.running.length > 0)
        {
            this.io.newline();
            this.io.line("Running now:");
            this.io.table(
                ["ID", "Job", "Queue", "Attempts", "Worker", "Running for"],
                snapshot.running.map((heldJob) => this.heldJobRowOf(heldJob))
            );
        }

        if (snapshot.lapsed.length > 0)
        {
            this.io.newline();
            this.io.line("Held by a lapsed lease:");
            this.io.table(
                ["ID", "Job", "Queue", "Attempts", "Last worker", "Held for"],
                snapshot.lapsed.map((heldJob) => this.heldJobRowOf(heldJob))
            );
            this.io.comment(
                "Their workers were lost while running them. The next worker that looks for a job reclaims each " +
                "one, and runs or fails it as its options say."
            );
        }

        this.io.newline();
        this.io.line(
            snapshot.outcomeUnknown > 0
                ? `Failed jobs: ${snapshot.failed + snapshot.outcomeUnknown}, ${snapshot.outcomeUnknown} with an ` +
                    "unknown outcome (see queue:failed --unknown)."
                : `Failed jobs: ${snapshot.failed}.`
        );

        await this.renderFinishedJobs(history, queues);
        this.renderSchedule(entries, runRecords, now);

        this.warnOfQueuesNoWorkerTakesFrom(safeConnectionName, snapshot, queues.workerPollIntervalMs());
        this.warnOfMissedScheduledRuns(safeConnectionName, UnservedWork.missedScheduledRuns(entries, runRecords, now), now);
        this.warnOfEntriesNoWorkerCanRun(queues.scheduleEntriesNoWorkerCanRun());

        return ExitCode.Success;
    }

    /**
     * How long finished jobs are kept, and how old the oldest is: past the
     * retention by more than a couple of prune runs, pruning is not keeping
     * up, and that is said.
     */
    private async renderFinishedJobs(history: DatabaseJobHistory, queues: QueueManager): Promise<void>
    {
        const { keepsFinishedJobs, retentionMs } = queues.finishedJobRetention();

        if (keepsFinishedJobs === false)
        {
            this.io.line("Finished jobs: not kept.");

            return;
        }

        const oldestAgeMs = await history.oldestFinishedJobAgeMs();

        this.io.line(
            oldestAgeMs === null
                ? `Finished jobs: kept for ${this.describeSpan(retentionMs)}; none are held now.`
                : `Finished jobs: kept for ${this.describeSpan(retentionMs)}; the oldest finished ` +
                    `${this.describeSpan(oldestAgeMs)} ago.`
        );

        if (oldestAgeMs !== null && oldestAgeMs > retentionMs + FinishedJobPruning.FALLEN_BEHIND_MARGIN_MS)
        {
            this.io.comment(
                "The oldest finished job is well past that, so pruning is not keeping up: the framework's " +
                "PruneFinishedJobsJob has been failing (see queue:failed), or no worker has been running for " +
                "this connection."
            );
        }
    }

    private renderSchedule(
        entries: readonly ScheduleEntry[],
        runRecords: ReadonlyMap<string, ScheduledRunRecord>,
        now: Instant
    ): void
    {
        if (entries.length === 0)
        {
            return;
        }

        this.io.newline();
        this.io.line("Scheduled jobs:");
        this.io.table(
            ["Job", "Schedule", "Time zone", "Last run queued was due", "Next run"],
            entries.map((entry) => [
                this.describeJob(entry.work.classKey, entry.work.kind),
                this.io.sanitise(entry.occurrences.expression),
                this.io.sanitise(entry.occurrences.timeZone),
                this.describeLastRun(runRecords.get(entry.taskKey) ?? { state: "none" }),
                this.describeNextRun(entry, now),
            ])
        );
        this.io.comment(
            "A worker for this connection queues each run as it comes due. A run that came due while no worker " +
            "was running is queued once when one next starts."
        );
    }

    /**
     * Ready jobs that no worker is taking, while nothing on the connection
     * runs: no worker is running for it, or none serves these queues.
     */
    private warnOfQueuesNoWorkerTakesFrom(
        safeConnectionName: string,
        snapshot: QueueStatsSnapshot,
        pollIntervalMs: number
    ): void
    {
        const unservedQueues = UnservedWork.queuesNoWorkerTakesFrom(snapshot, pollIntervalMs);

        if (unservedQueues.length === 0)
        {
            return;
        }

        const readyJobCount = unservedQueues.reduce((count, queueSize) => count + queueSize.ready, 0);
        const oldestWaitMs = Math.max(...unservedQueues.map((queueSize) => queueSize.oldestReadyWaitMs ?? 0));
        const queueNames = unservedQueues.map((queueSize) => `'${this.io.sanitise(queueSize.queue)}'`).join(", ");

        this.io.alert(`No worker is taking jobs on queue connection '${safeConnectionName}'.`);
        this.io.warn(
            `${readyJobCount} ready job(s) on ${queueNames} have waited up to ${this.describeSpan(oldestWaitMs)}, and ` +
            "no job on this connection is running. They will never run unless a worker is started for this " +
            `connection: \`bun voltis queue:work --connection=${safeConnectionName}\`, or ` +
            `\`bun voltis queue:start --connection=${safeConnectionName}\`. A worker started with \`--queue\` ` +
            "takes jobs only from the queues it names."
        );
    }

    /**
     * Scheduled runs that came due and were not queued: no worker running
     * this version of the application has been running for the connection.
     */
    private warnOfMissedScheduledRuns(
        safeConnectionName: string,
        missedRuns: readonly MissedScheduledRun[],
        now: Instant
    ): void
    {
        if (missedRuns.length === 0)
        {
            return;
        }

        this.io.alert(`No worker is running the schedule on queue connection '${safeConnectionName}'.`);

        for (const missedRun of missedRuns)
        {
            this.io.warn(`  ${this.describeScheduledJob(missedRun.entry)}: ${this.describeMissedRun(missedRun, now)}`);
        }

        this.io.warn(
            "A worker for this connection queues each run as it comes due, and a starting worker queues the most " +
            "recent run it missed, so no worker running this version of the application has been running for this " +
            "connection since these runs came due. Workers started before an entry was added do not run it, so " +
            "restart them after a deploy with `bun voltis queue:restart`. Until one is running, these jobs will never run."
        );
    }

    /**
     * Scheduled jobs on a connection no worker can serve, such as a sync
     * connection: they never run, whichever connection this reads.
     */
    private warnOfEntriesNoWorkerCanRun(entries: readonly ScheduleEntry[]): void
    {
        if (entries.length === 0)
        {
            return;
        }

        this.io.alert("Scheduled jobs are declared on a queue connection no worker can serve.");

        for (const entry of entries)
        {
            this.io.warn(
                `  ${this.describeScheduledJob(entry)}, on connection '${this.io.sanitise(entry.work.options.connection)}'`
            );
        }

        this.io.warn(
            "Only a database queue connection has workers, so these jobs will never run. Give each a database " +
            "connection in its options, or make one the default connection."
        );
    }

    private describeScheduledJob(entry: ScheduleEntry): string
    {
        return `${this.describeJob(entry.work.classKey, entry.work.kind)} (${this.io.sanitise(entry.occurrences.expression)})`;
    }

    private describeMissedRun(missedRun: MissedScheduledRun, now: Instant): string
    {
        switch (missedRun.state)
        {
            case "never-recorded":
                return "no worker running this version of the application has queued a run of it.";
            case "behind":
            {
                const missedForMs = now.toEpochMilliseconds() - missedRun.firstMissedRunDueAt.toEpochMilliseconds();

                return "no run has been queued since the one due at " +
                    `${missedRun.firstMissedRunDueAt.toIso({ precision: "seconds" })}, ${this.describeSpan(missedForMs)} ago.`;
            }
        }
    }

    private describeLastRun(record: ScheduledRunRecord): string
    {
        switch (record.state)
        {
            case "none":
                return "none yet";
            case "unreadable":
                return "unreadable";
            case "recorded":
                return record.lastRunDueAt.toIso({ precision: "seconds" });
        }
    }

    private describeNextRun(entry: ScheduleEntry, now: Instant): string
    {
        const nextRun = entry.occurrences.nextAfter(now);

        if (nextRun === null)
        {
            return "never";
        }

        const untilMs = nextRun.toEpochMilliseconds() - now.toEpochMilliseconds();

        return `${nextRun.toIso({ precision: "seconds" })} (in ${this.describeSpan(untilMs)})`;
    }

    private queueRowOf(queueSize: QueueSizeRow): readonly string[]
    {
        return [
            this.io.sanitise(queueSize.queue),
            String(queueSize.ready),
            String(queueSize.delayed),
            String(queueSize.running),
            String(queueSize.lapsed),
            queueSize.oldestReadyWaitMs === null ? "-" : this.describeSpan(queueSize.oldestReadyWaitMs),
        ];
    }

    private heldJobRowOf(heldJob: HeldJobRow): readonly string[]
    {
        return [
            this.io.sanitise(heldJob.id),
            this.describeJob(heldJob.job, heldJob.kind),
            this.io.sanitise(heldJob.queue),
            String(heldJob.attempts),
            this.io.sanitise(heldJob.workerId),
            this.describeSpan(heldJob.heldForMs),
        ];
    }
}
