import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { sql } from "@voltis/modules/Database/Query/Helpers/sql";
import { QueueSchemaSql } from "@voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueTables } from "@voltis/modules/Queue/Drivers/Database/QueueTables";
import type { DeclaredQueueTables } from "@voltis/modules/Queue/Drivers/Database/Types/DeclaredQueueTables";
import type { ResolvedQueueTableNames } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";
import { QualifiedJobName } from "@voltis/modules/Queue/History/QualifiedJobName";
import type { FailedJobClassCount } from "@voltis/modules/Queue/History/Types/FailedJobClassCount";
import type { FailedJobSelection } from "@voltis/modules/Queue/History/Types/FailedJobSelection";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { FailedJobList, FailedJobNameCount, JobRetryReport, NamedJobRetryReport } from "@voltis/modules/Queue/Types/FailedJobRow";
import type { HeldJobRow, QueueSizeRow, QueueStatsSnapshot } from "@voltis/modules/Queue/Types/QueueStatsSnapshot";
import type { ScheduledRunRecord } from "@voltis/modules/Queue/Types/ScheduledRunRecord";

/**
 * What became of a connection's jobs, read from the write side, since an
 * operator asks about what is true now. It sits apart from the driver so a
 * queue kept elsewhere could still keep its history in the database.
 *
 * TODO: a contract here when a second history backend lands. It has one
 * implementation, so it is a concrete class for now.
 */
export class DatabaseJobHistory
{
    public static readonly displayName: string = "DatabaseJobHistory";

    /** How many held jobs a snapshot lists, of each kind. */
    private static readonly MAXIMUM_LISTED_HELD_JOBS: number = 100;

    /** How many finished jobs one statement of a prune removes. */
    public static readonly PRUNE_BATCH_SIZE: number = 5000;

    /** A malformed id is one that holds no job, not a failed statement. */
    private static readonly UUID_PATTERN: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

    private readonly tables: DeclaredQueueTables;

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly names: ResolvedQueueTableNames
    )
    {
        this.tables = QueueTables.declare(names);
    }

    /**
     * The newest failures first, up to `limit`, and whether older ones were
     * left out. One more row than the limit is read to tell.
     *
     * The failure time is read as epoch milliseconds in text, `null` when
     * not finite, and judged here, so a hand-edited time no date can hold
     * reads as `null` instead of failing the whole read.
     */
    public async failedJobs(options: {
        readonly onlyOutcomeUnknown: boolean;
        readonly limit: number;
    }): Promise<FailedJobList>
    {
        const failed = this.tables.failed;
        const selected = this.connection.write.from(failed).select(
            failed.id,
            failed.queue,
            failed.kind,
            failed.job,
            failed.attempts,
            failed.runOnce,
            failed.failureKind,
            failed.errorClass,
            failed.errorMessage,
            sql<string | null>`case when isfinite(${failed.failedAt})
                then round(extract(epoch from ${failed.failedAt}) * 1000)::bigint::text
            end`.as("failedAtMs")
        );
        const filtered = options.onlyOutcomeUnknown
            ? selected.where(failed.failureKind.eq(JobFailureKind.OutcomeUnknown))
            : selected;
        // One row past the largest safe integer cannot be asked for, and no
        // table holds that many rows, so such a limit is read as it is.
        const readLimit = Math.min(options.limit + 1, Number.MAX_SAFE_INTEGER);
        const rows = await filtered.orderBy(failed.failedAt.desc(), failed.id.desc()).limit(readLimit).get();
        const listedRows = rows.slice(0, options.limit);

        return {
            jobs: listedRows.map((row) => ({
                id: row.id,
                queue: row.queue,
                kind: row.kind,
                job: row.job,
                attempts: row.attempts,
                runOnce: row.runOnce,
                failureKind: row.failureKind,
                errorClass: row.errorClass,
                errorMessage: row.errorMessage,
                failedAt: DatabaseJobHistory.instantFromEpochText(row.failedAtMs),
            })),
            hasMore: rows.length > options.limit,
        };
    }

    /**
     * Puts failed jobs back to wait for a worker, as new: no attempts used, no
     * wait recorded, and no start claimed. A job keeps its id and the time it
     * was first queued. `force` is what lets a `runOnce` job go back, since it
     * may already have taken effect, and it still runs at most once from
     * there.
     */
    public async retry(selection: "all" | readonly string[], options: { readonly force: boolean }): Promise<JobRetryReport>
    {
        if (selection === "all")
        {
            const everyFailedJob: FailedJobSelection = { by: "all" };
            const skippedRunOnce = options.force ? 0 : await this.countRunOnceFailures(everyFailedJob);

            return {
                retried: await this.moveBackToJobs(everyFailedJob, options.force),
                skippedRunOnce: skippedRunOnce,
                notFound: [],
            };
        }

        const validIds = selection.filter((id) => DatabaseJobHistory.UUID_PATTERN.test(id));

        if (validIds.length === 0)
        {
            return { retried: 0, skippedRunOnce: 0, notFound: selection };
        }

        const failed = this.tables.failed;
        const foundRows = await this.connection.write.from(failed).select(failed.id).where(failed.id.in(validIds)).get();
        const foundIds = new Set(foundRows.map((foundRow) => foundRow.id.toLowerCase()));
        const namedJobs: FailedJobSelection = { by: "id", ids: validIds };
        const skippedRunOnce = options.force ? 0 : await this.countRunOnceFailures(namedJobs);

        return {
            retried: await this.moveBackToJobs(namedJobs, options.force),
            skippedRunOnce: skippedRunOnce,
            notFound: selection.filter((id) => foundIds.has(id.toLowerCase()) === false),
        };
    }

    /**
     * Puts back every failed job of the class an operator names `jobName`
     * (see {@link QualifiedJobName}), as {@link retry} does: a `runOnce`
     * job goes back only when forced. When no failed job has that class,
     * nothing is retried, and the answer lists the names that do have
     * failed jobs, for the caller to show.
     *
     * The failed jobs' class keys are read first, and the jobs are then
     * moved by class key in one statement, so a job that fails under one
     * of those keys between the two goes back with the rest.
     */
    public async retryJobsNamed(jobName: string, options: { readonly force: boolean }): Promise<NamedJobRetryReport>
    {
        const failedClasses = await this.failedJobsByClassKey();
        const namedClassKeys = failedClasses
            .filter((failedClass) => QualifiedJobName.ofClassKey(failedClass.jobClassKey) === jobName)
            .map((failedClass) => failedClass.jobClassKey);

        if (namedClassKeys.length === 0)
        {
            return DatabaseJobHistory.reportOfNoneFound(failedClasses);
        }

        const jobsOfTheClass: FailedJobSelection = { by: "class-key", jobClassKeys: namedClassKeys };
        const skippedRunOnce = options.force ? 0 : await this.countRunOnceFailures(jobsOfTheClass);

        return {
            outcome: "found",
            retried: await this.moveBackToJobs(jobsOfTheClass, options.force),
            skippedRunOnce: skippedRunOnce,
        };
    }

    /**
     * Removes the history of jobs finished before `before`, oldest first,
     * and answers how many it removed.
     *
     * It deletes in chunks of {@link PRUNE_BATCH_SIZE}, each a statement of
     * its own outside any transaction, until a chunk comes back short. So
     * the first prune after `finishedJobs` is turned on, or its retention
     * shortened, never holds its locks for one very large delete, and a
     * prune that stops partway leaves a smaller backlog for the next one,
     * never half a transaction. When fewer rows are due than one chunk
     * holds, that is one statement. `shouldStop` is asked between chunks.
     */
    public async prune(before: Instant, shouldStop: () => boolean): Promise<number>
    {
        const finished = this.tables.finished;
        let prunedCount = 0;

        while (true)
        {
            const dueIds = this.connection.from(finished)
                .select(finished.id)
                .where(finished.finishedAt.lt(before))
                .orderBy(finished.finishedAt.asc())
                .limit(DatabaseJobHistory.PRUNE_BATCH_SIZE)
                .single();
            const chunkCount = await this.connection.delete(finished).where(finished.id.in(dueIds)).execute();

            prunedCount += chunkCount;

            if (chunkCount < DatabaseJobHistory.PRUNE_BATCH_SIZE || shouldStop())
            {
                return prunedCount;
            }
        }
    }

    /**
     * How long ago the oldest finished job finished, or `null` when none is
     * kept. One read of the index on the time, and a time that is not finite
     * is passed over, since no age can be worked out from it.
     */
    public async oldestFinishedJobAgeMs(): Promise<number | null>
    {
        const finishedTable = QueueSchemaSql.quoteIdentifier(this.names.finished);
        const rows = await this.connection.write.select<{ ageMs: string | null }>(
            `select round(extract(epoch from ($1::timestamptz - finished_at)) * 1000)::bigint::text as "ageMs"
            from ${finishedTable}
            where isfinite(finished_at)
            order by finished_at
            limit 1`,
            [Clock.now()]
        );
        const ageMs = rows[0]?.ageMs ?? null;

        // An age past what a number holds exactly is still an age: only its
        // last digits are lost, and it is compared and shown, never stored.
        return ageMs === null ? null : Number(ageMs);
    }

    /**
     * What is recorded of each of `taskKeys`' runs, one answer per key: the
     * time the last run a worker queued was due, that no worker has seen the
     * entry yet, or that its recorded time is one no date can hold.
     */
    public async scheduledRunRecords(taskKeys: readonly string[]): Promise<ReadonlyMap<string, ScheduledRunRecord>>
    {
        const records = new Map<string, ScheduledRunRecord>(taskKeys.map((taskKey) => [taskKey, { state: "none" }]));

        if (taskKeys.length === 0)
        {
            return records;
        }

        const schedulesTable = QueueSchemaSql.quoteIdentifier(this.names.schedules);
        const rows = await this.connection.write.select<{ task: string; lastRunDueAtMs: string | null }>(
            `select task,
                case when isfinite(last_run_due_at)
                    then round(extract(epoch from last_run_due_at) * 1000)::bigint::text
                end as "lastRunDueAtMs"
            from ${schedulesTable}
            where task = any($1::text[])`,
            [taskKeys]
        );

        for (const row of rows)
        {
            if (records.has(row.task))
            {
                records.set(row.task, DatabaseJobHistory.recordOf(row.lastRunDueAtMs));
            }
        }

        return records;
    }

    private static recordOf(lastRunDueAtMs: string | null): ScheduledRunRecord
    {
        const lastRunDueAt = DatabaseJobHistory.instantFromEpochText(lastRunDueAtMs);

        return lastRunDueAt === null ? { state: "unreadable" } : { state: "recorded", lastRunDueAt: lastRunDueAt };
    }

    /**
     * A time read from a row as epoch milliseconds in text is judged, since
     * a row comes from outside the process: one that is not finite (`null`),
     * or past what a date can hold, answers `null` rather than a time that
     * would fail when it is shown.
     */
    private static instantFromEpochText(epochMillisecondsText: string | null): Instant | null
    {
        const epochMilliseconds = epochMillisecondsText === null ? Number.NaN : Number(epochMillisecondsText);

        if (Number.isSafeInteger(epochMilliseconds) === false
            || Math.abs(epochMilliseconds) > QueueValueDomain.MAXIMUM_EPOCH_MS)
        {
            return null;
        }

        return Instant.fromEpochMilliseconds(epochMilliseconds);
    }

    public async stats(): Promise<QueueStatsSnapshot>
    {
        const now = Clock.now();
        const [queues, running, lapsed, failureCounts] = await Promise.all([
            this.queueSizes(now),
            this.heldJobs(now, "reserved_until > $1"),
            this.heldJobs(now, "reserved_until <= $1"),
            this.failureCounts(),
        ]);

        return {
            queues: queues,
            running: running,
            lapsed: lapsed,
            failed: failureCounts.failed,
            outcomeUnknown: failureCounts.outcomeUnknown,
        };
    }

    /** How many failed jobs each class key has. */
    private async failedJobsByClassKey(): Promise<readonly FailedJobClassCount[]>
    {
        const failed = this.tables.failed;
        const rows = await this.connection.write.from(failed)
            .select(failed.job, count())
            .groupBy(failed.job)
            .get();

        return rows.map((row) => ({ jobClassKey: row.job, failedJobs: row.count }));
    }

    /**
     * The `not-found` answer over what the failed jobs table holds: the
     * failed jobs counted by name, in name order, with the jobs whose class
     * has no qualified name counted apart.
     */
    private static reportOfNoneFound(failedClasses: readonly FailedJobClassCount[]): NamedJobRetryReport
    {
        const failedJobsByName = new Map<string, number>();
        let unnameableJobs = 0;

        for (const failedClass of failedClasses)
        {
            const name = QualifiedJobName.ofClassKey(failedClass.jobClassKey);

            if (name === null)
            {
                unnameableJobs += failedClass.failedJobs;
            }
            else
            {
                failedJobsByName.set(name, (failedJobsByName.get(name) ?? 0) + failedClass.failedJobs);
            }
        }

        const failedJobNames: FailedJobNameCount[] = [...failedJobsByName]
            .map(([name, failedJobs]) => ({ name: name, failedJobs: failedJobs }))
            .sort((left, right) => (left.name < right.name ? -1 : 1));

        return { outcome: "not-found", failedJobNames: failedJobNames, unnameableJobs: unnameableJobs };
    }

    private async countRunOnceFailures(selection: FailedJobSelection): Promise<number>
    {
        const failed = this.tables.failed;
        const runOnceFailures = this.connection.write.from(failed).where(failed.runOnce.eq(true));

        switch (selection.by)
        {
            case "all":
                return await runOnceFailures.count();
            case "id":
                return await runOnceFailures.where(failed.id.in(selection.ids)).count();
            case "class-key":
                return await runOnceFailures.where(failed.job.in(selection.jobClassKeys)).count();
        }
    }

    /** The removal of the failed jobs `selection` is over, before any `runOnce` job is left out of it. */
    private removalOf(selection: FailedJobSelection)
    {
        const failed = this.tables.failed;

        switch (selection.by)
        {
            case "all":
                return this.connection.delete(failed).allowUnrestricted();
            case "id":
                return this.connection.delete(failed).where(failed.id.in(selection.ids));
            case "class-key":
                return this.connection.delete(failed).where(failed.job.in(selection.jobClassKeys));
        }
    }

    private async moveBackToJobs(selection: FailedJobSelection, force: boolean): Promise<number>
    {
        const { jobs, failed } = this.tables;
        const now = Clock.now();
        const selected = this.removalOf(selection);
        const movable = force ? selected : selected.where(failed.runOnce.eq(false));
        const removed = movable
            .returning(...QueueTables.jobFieldsOf(failed))
            .as("removed");

        return await this.connection.with(removed)
            .insert(jobs)
            .columns(...QueueTables.jobFieldsOf(jobs))
            .from(this.connection.from(removed).select(
                removed.id,
                removed.queue,
                removed.kind,
                removed.job,
                removed.payload,
                sql<number>`0::integer`.as("attempts"),
                removed.maxAttempts,
                removed.timeoutMs,
                removed.backoff,
                removed.onLeaseLost,
                removed.runOnce,
                sql<Instant>`${now}::timestamptz`.as("availableAt"),
                sql<Instant | null>`null::timestamptz`.as("reservedAt"),
                sql<Instant | null>`null::timestamptz`.as("reservedUntil"),
                sql<string | null>`null::text`.as("reservedBy"),
                sql<Instant | null>`null::timestamptz`.as("startedAt"),
                sql<string | null>`null::bigint`.as("waitMs"),
                sql<string | null>`null::text`.as("lastError"),
                removed.createdAt
            ))
            .execute();
    }

    /**
     * A lapsed lease counts on its own, so a crashed job does not read as a
     * backed-up queue. A time that is not finite cannot have a wait worked out
     * from it, so it counts as ready without setting the figure.
     */
    private async queueSizes(now: Instant): Promise<readonly QueueSizeRow[]>
    {
        const jobsTable = QueueSchemaSql.quoteIdentifier(this.names.jobs);
        const rows = await this.connection.write.select<{
            queue: string;
            ready: number;
            delayed: number;
            running: number;
            lapsed: number;
            oldestReadyWaitMs: string | null;
        }>(
            `select queue,
                count(*) filter (where reserved_by is null and available_at <= $1)::integer as ready,
                count(*) filter (where reserved_by is null and available_at > $1)::integer as delayed,
                count(*) filter (where reserved_by is not null and reserved_until > $1)::integer as running,
                count(*) filter (where reserved_by is not null and reserved_until <= $1)::integer as lapsed,
                round(extract(epoch from ($1::timestamptz - min(available_at) filter (
                    where reserved_by is null and available_at <= $1 and isfinite(available_at)
                ))) * 1000)::bigint::text as "oldestReadyWaitMs"
            from ${jobsTable}
            group by queue
            order by queue`,
            [now]
        );

        return rows.map((row) => ({
            queue: row.queue,
            ready: row.ready,
            delayed: row.delayed,
            running: row.running,
            lapsed: row.lapsed,
            oldestReadyWaitMs: row.oldestReadyWaitMs === null ? null : Number(row.oldestReadyWaitMs),
        }));
    }

    private async heldJobs(now: Instant, leaseCondition: string): Promise<readonly HeldJobRow[]>
    {
        const jobsTable = QueueSchemaSql.quoteIdentifier(this.names.jobs);
        const rows = await this.connection.write.select<{
            id: string;
            queue: string;
            kind: string;
            job: string;
            attempts: number;
            reserved_by: string;
            heldForMs: string | null;
        }>(
            `select id, queue, kind, job, attempts, reserved_by,
                case when isfinite(reserved_at)
                    then round(extract(epoch from ($1::timestamptz - reserved_at)) * 1000)::bigint::text
                end as "heldForMs"
            from ${jobsTable}
            where reserved_by is not null and ${leaseCondition}
            order by reserved_at, id
            limit ${DatabaseJobHistory.MAXIMUM_LISTED_HELD_JOBS}`,
            [now]
        );

        return rows.map((row) => ({
            id: row.id,
            queue: row.queue,
            kind: row.kind,
            job: row.job,
            attempts: row.attempts,
            workerId: row.reserved_by,
            heldForMs: row.heldForMs === null ? 0 : Number(row.heldForMs),
        }));
    }

    private async failureCounts(): Promise<{ readonly failed: number; readonly outcomeUnknown: number }>
    {
        const failedTable = QueueSchemaSql.quoteIdentifier(this.names.failed);
        const rows = await this.connection.write.select<{ failed: number; outcomeUnknown: number }>(
            `select
                count(*) filter (where failure_kind <> $1)::integer as failed,
                count(*) filter (where failure_kind = $1)::integer as "outcomeUnknown"
            from ${failedTable}`,
            [JobFailureKind.OutcomeUnknown]
        );

        return { failed: rows[0]?.failed ?? 0, outcomeUnknown: rows[0]?.outcomeUnknown ?? 0 };
    }
}
