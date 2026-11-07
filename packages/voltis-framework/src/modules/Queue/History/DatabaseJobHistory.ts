import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import { sql } from "@voltis/modules/Database/Query/Helpers/sql";
import { QueueSchemaSql } from "@voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueTables } from "@voltis/modules/Queue/Drivers/Database/QueueTables";
import type { DeclaredQueueTables } from "@voltis/modules/Queue/Drivers/Database/Types/DeclaredQueueTables";
import type { ResolvedQueueTableNames } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";
import type { FailedJobRow, JobRetryReport } from "@voltis/modules/Queue/Types/FailedJobRow";
import type { HeldJobRow, QueueSizeRow, QueueStatsSnapshot } from "@voltis/modules/Queue/Types/QueueStatsSnapshot";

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

    /** The newest failures first, up to `limit`. */
    public async failedJobs(options: {
        readonly onlyOutcomeUnknown: boolean;
        readonly limit: number;
    }): Promise<readonly FailedJobRow[]>
    {
        const failed = this.tables.failed;
        const selected = this.connection.write.from(failed).select(
            failed.id,
            failed.queue,
            failed.job,
            failed.attempts,
            failed.runOnce,
            failed.failureKind,
            failed.errorClass,
            failed.errorMessage,
            failed.failedAt
        );
        const filtered = options.onlyOutcomeUnknown
            ? selected.where(failed.failureKind.eq(JobFailureKind.OutcomeUnknown))
            : selected;

        return await filtered.orderBy(failed.failedAt.desc(), failed.id.desc()).limit(options.limit).get();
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
            const skippedRunOnce = options.force ? 0 : await this.countRunOnceFailures(null);

            return { retried: await this.moveBackToJobs(null, options.force), skippedRunOnce: skippedRunOnce, notFound: [] };
        }

        const validIds = selection.filter((id) => DatabaseJobHistory.UUID_PATTERN.test(id));

        if (validIds.length === 0)
        {
            return { retried: 0, skippedRunOnce: 0, notFound: selection };
        }

        const failed = this.tables.failed;
        const foundRows = await this.connection.write.from(failed).select(failed.id).where(failed.id.in(validIds)).get();
        const foundIds = new Set(foundRows.map((foundRow) => foundRow.id.toLowerCase()));
        const skippedRunOnce = options.force ? 0 : await this.countRunOnceFailures(validIds);

        return {
            retried: await this.moveBackToJobs(validIds, options.force),
            skippedRunOnce: skippedRunOnce,
            notFound: selection.filter((id) => foundIds.has(id.toLowerCase()) === false),
        };
    }

    /** Removes the history of jobs finished before `before`. */
    public async prune(before: Instant): Promise<number>
    {
        const finished = this.tables.finished;

        return await this.connection.delete(finished).where(finished.finishedAt.lt(before)).execute();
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

    private async countRunOnceFailures(ids: readonly string[] | null): Promise<number>
    {
        const failed = this.tables.failed;
        const runOnceFailures = this.connection.write.from(failed).where(failed.runOnce.eq(true));

        return await (ids === null ? runOnceFailures : runOnceFailures.where(failed.id.in(ids))).count();
    }

    /** Over `ids`, or over every failed job when it is `null`. */
    private async moveBackToJobs(ids: readonly string[] | null, force: boolean): Promise<number>
    {
        const { jobs, failed } = this.tables;
        const now = Clock.now();
        const named = ids === null
            ? this.connection.delete(failed).allowUnrestricted()
            : this.connection.delete(failed).where(failed.id.in(ids));
        const movable = force ? named : named.where(failed.runOnce.eq(false));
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
            job: string;
            attempts: number;
            reserved_by: string;
            heldForMs: string | null;
        }>(
            `select id, queue, job, attempts, reserved_by,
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
