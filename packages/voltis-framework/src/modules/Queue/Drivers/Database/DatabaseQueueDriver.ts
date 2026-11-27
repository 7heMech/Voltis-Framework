import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import type { FragmentInterpolation } from "@voltis/modules/Database/Query/Expressions/Types/FragmentInterpolation";
import { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
import { sql } from "@voltis/modules/Database/Query/Helpers/sql";
import { Clock } from "@voltis/modules/DateTime/Clock";
import type { StandaloneConnectionTarget } from "@voltis/modules/Database/Types/StandaloneConnectionTarget";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { JobRowReader } from "@voltis/modules/Queue/Drivers/Database/JobRowReader";
import { QueueTableInspector } from "@voltis/modules/Queue/Drivers/Database/QueueTableInspector";
import { QueueTables } from "@voltis/modules/Queue/Drivers/Database/QueueTables";
import type { DeclaredQueueTables } from "@voltis/modules/Queue/Drivers/Database/Types/DeclaredQueueTables";
import type { ResolvedQueueTableNames } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import type { WorkableQueueDriver } from "@voltis/modules/Queue/Drivers/QueueDriver";
import { QueueTableMismatchError } from "@voltis/modules/Queue/Errors/QueueTableMismatchError";
import { QueueTablesMissingError } from "@voltis/modules/Queue/Errors/QueueTablesMissingError";
import { FailureText } from "@voltis/modules/Queue/Internal/FailureText";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { DatabaseLeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import type {
    JobFailureRecord,
    JobFinishRecord,
    JobRelease,
    LeaseSettlement,
    StartClaim,
} from "@voltis/modules/Queue/Types/JobSettlement";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { ScheduledRunClaim } from "@voltis/modules/Queue/Scheduling/Types/ScheduledRunClaim";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";
import type { ReservationResult } from "@voltis/modules/Queue/Types/ReservationResult";
import type { ScheduleBeginning, ScheduledRunPush } from "@voltis/modules/Queue/Types/ScheduledRunPush";

/**
 * Keeps a connection's jobs in Postgres. A push is an ordinary insert, so it
 * joins a transaction around it by itself, and flags sticky as any write does.
 * Every change to a held job is one statement, so no job can be half moved,
 * and any number of workers can share the tables.
 */
export class DatabaseQueueDriver implements WorkableQueueDriver
{
    public static readonly displayName: string = "DatabaseQueueDriver";

    /** Postgres's SQLSTATE for a table that does not exist. */
    private static readonly UNDEFINED_TABLE_SQL_STATE: string = "42P01";

    public readonly transactionConnection: string;

    private readonly tables: DeclaredQueueTables;
    private readonly inspector: QueueTableInspector;

    /**
     * A job id no row holds, bound where a renewal binds its job, so the plan
     * can find that position in the compiled statement.
     */
    private static readonly PLAN_JOB_ID_PLACEHOLDER: string = "00000000-0000-7000-8000-000000000000";

    public constructor(
        private readonly queueConnectionName: string,
        databaseConnectionName: string,
        private readonly connection: DatabaseConnection,
        private readonly names: ResolvedQueueTableNames,
        private readonly keepsFinishedJobs: boolean,
        private readonly standaloneConnectionTarget: () => StandaloneConnectionTarget
    )
    {
        this.transactionConnection = databaseConnectionName;
        this.tables = QueueTables.declare(names);
        this.inspector = new QueueTableInspector(connection, names);
    }

    public async push(envelope: QueuedJobEnvelope): Promise<void>
    {
        await this.translatingMissingTableError(async () =>
            await this.connection.insert(this.tables.jobs).values({
                id: envelope.id,
                queue: envelope.queue,
                kind: envelope.kind,
                job: envelope.job,
                payload: envelope.payload,
                attempts: envelope.attempts,
                maxAttempts: envelope.maxAttempts,
                timeoutMs: envelope.timeoutMs,
                backoff: envelope.backoff,
                onLeaseLost: envelope.onLeaseLost,
                runOnce: envelope.runOnce,
                availableAt: envelope.availableAt,
                createdAt: envelope.createdAt,
            }).execute()
        );
    }

    public async requireReady(): Promise<void>
    {
        const tableStates = (await this.inspector.inspect())
            .filter((tableState) => tableState.tableKey !== "finished" || this.keepsFinishedJobs);

        for (const { tableKey, inspection } of tableStates)
        {
            if (inspection.state === "mismatched" || inspection.state === "not-a-table")
            {
                throw new QueueTableMismatchError(this.queueConnectionName, tableKey, inspection);
            }
        }

        const absentTables = tableStates.filter((tableState) => tableState.inspection.state === "absent");

        if (absentTables.length > 0)
        {
            throw new QueueTablesMissingError(
                this.queueConnectionName,
                absentTables.map((tableState) => tableState.inspection.tableName)
            );
        }
    }

    public async reserve(selection: QueueSelection, workerId: string, lease: Duration): Promise<ReservationResult>
    {
        if (selection.kind === "every-queue")
        {
            return await this.reserveFrom(null, workerId, lease);
        }

        for (const queueName of selection.queues)
        {
            const result = await this.reserveFrom(queueName, workerId, lease);

            if (result.outcome !== "none")
            {
                return result;
            }
        }

        return { outcome: "none" };
    }

    public async claimStart(lease: JobLease): Promise<StartClaim>
    {
        const jobs = this.tables.jobs;
        const now = Clock.now();
        const claimedCount = await this.translatingMissingTableError(async () =>
            await this.connection.update(jobs)
                .set({ startedAt: now })
                .where(jobs.id.eq(lease.jobId))
                .where(jobs.reservedBy.eq(lease.workerId))
                .where(jobs.reservedUntil.gt(now))
                .where(jobs.startedAt.isNull())
                .execute()
        );

        return claimedCount === 1 ? "claimed" : "lease-lost";
    }

    public async renewLease(lease: JobLease, duration: Duration): Promise<LeaseSettlement>
    {
        const jobs = this.tables.jobs;
        const now = Clock.now();
        const renewedCount = await this.translatingMissingTableError(async () =>
            await this.connection.update(jobs)
                .set({ reservedUntil: now.plus(duration) })
                .where(jobs.id.eq(lease.jobId))
                .where(jobs.reservedBy.eq(lease.workerId))
                .where(jobs.reservedUntil.gt(now))
                .execute()
        );

        return DatabaseQueueDriver.settlementOf(renewedCount);
    }

    /**
     * The statement `renewLease()` runs, compiled once with stand-ins for the
     * job, the new expiry and the time of the renewal, and the positions they
     * bind at, found by the values themselves rather than by reading the SQL.
     * The thread binds the real ones on each renewal.
     */
    public leaseRenewalPlan(workerId: string): DatabaseLeaseRenewalPlan
    {
        const jobs = this.tables.jobs;
        const reservedUntilPlaceholder = Instant.fromEpochMilliseconds(0);
        const renewedAtPlaceholder = Instant.fromEpochMilliseconds(1);
        const statement = this.connection.update(jobs)
            .set({ reservedUntil: reservedUntilPlaceholder })
            .where(jobs.id.eq(DatabaseQueueDriver.PLAN_JOB_ID_PLACEHOLDER))
            .where(jobs.reservedBy.eq(workerId))
            .where(jobs.reservedUntil.gt(renewedAtPlaceholder))
            .toSql();
        const parameters = statement.parameters;

        return {
            driver: "database",
            connection: this.standaloneConnectionTarget(),
            statementText: statement.text,
            parameterCount: parameters.length,
            jobIdParameterIndex: DatabaseQueueDriver.onlyPositionOf(parameters, DatabaseQueueDriver.PLAN_JOB_ID_PLACEHOLDER),
            workerIdParameterIndex: DatabaseQueueDriver.onlyPositionOf(parameters, workerId),
            reservedUntilParameterIndex: DatabaseQueueDriver.onlyPositionOf(parameters, reservedUntilPlaceholder),
            renewedAtParameterIndex: DatabaseQueueDriver.onlyPositionOf(parameters, renewedAtPlaceholder),
        };
    }

    public async finish(lease: JobLease, record: JobFinishRecord): Promise<LeaseSettlement>
    {
        if (this.keepsFinishedJobs === false)
        {
            return await this.drop(lease);
        }

        const finished = this.tables.finished;
        const removed = this.removedJob(lease);
        const movedCount = await this.translatingMissingTableError(async () =>
            await this.connection.with(removed)
                .insert(finished)
                .columns(...QueueTables.jobFieldsOf(finished), finished.durationMs, finished.finishedAt)
                .from(this.connection.from(removed).select(
                    ...QueueTables.jobFieldsOf(removed),
                    sql<number>`${record.durationMs}::bigint`.as("durationMs"),
                    sql<Instant>`${Clock.now()}::timestamptz`.as("finishedAt")
                ))
                .execute()
        );

        return DatabaseQueueDriver.settlementOf(movedCount);
    }

    public async release(lease: JobLease, jobRelease: JobRelease): Promise<LeaseSettlement>
    {
        const jobs = this.tables.jobs;
        const released = this.connection.update(jobs).set({
            reservedAt: null,
            reservedUntil: null,
            reservedBy: null,
            availableAt: jobRelease.availableAt,
            lastError: jobRelease.lastError === null ? null : FailureText.prepare(jobRelease.lastError),
        });
        const counted = jobRelease.countAttempt ? released : released.decrement(jobs.attempts);
        const releasedCount = await this.translatingMissingTableError(async () =>
            await counted
                .where(jobs.id.eq(lease.jobId))
                .where(jobs.reservedBy.eq(lease.workerId))
                .execute()
        );

        return DatabaseQueueDriver.settlementOf(releasedCount);
    }

    public async fail(lease: JobLease, failure: JobFailureRecord): Promise<LeaseSettlement>
    {
        const failed = this.tables.failed;
        const removed = this.removedJob(lease);
        const [id, queue, kind, job, payload, attempts, ...fieldsAfterAttempts] = QueueTables.jobFieldsOf(removed);
        const attemptsRecorded = failure.countAttempt ? attempts : attempts.minus(1).as("attempts");
        const errorStack = failure.errorStack === null ? null : FailureText.prepare(failure.errorStack);
        const movedCount = await this.translatingMissingTableError(async () =>
            await this.connection.with(removed)
                .insert(failed)
                .columns(
                    ...QueueTables.jobFieldsOf(failed),
                    failed.failureKind,
                    failed.errorClass,
                    failed.errorMessage,
                    failed.errorStack,
                    failed.failedAt
                )
                .from(this.connection.from(removed).select(
                    id,
                    queue,
                    kind,
                    job,
                    payload,
                    attemptsRecorded,
                    ...fieldsAfterAttempts,
                    sql<string>`${failure.kind}::text`.as("failureKind"),
                    sql<string>`${FailureText.prepare(failure.errorClass)}::text`.as("errorClass"),
                    sql<string>`${FailureText.prepare(failure.errorMessage)}::text`.as("errorMessage"),
                    sql<string | null>`${errorStack}::text`.as("errorStack"),
                    sql<Instant>`${Clock.now()}::timestamptz`.as("failedAt")
                ))
                .execute()
        );

        return DatabaseQueueDriver.settlementOf(movedCount);
    }

    public async drop(lease: JobLease): Promise<LeaseSettlement>
    {
        const jobs = this.tables.jobs;
        const droppedCount = await this.translatingMissingTableError(async () =>
            await this.connection.delete(jobs)
                .where(jobs.id.eq(lease.jobId))
                .where(jobs.reservedBy.eq(lease.workerId))
                .execute()
        );

        return DatabaseQueueDriver.settlementOf(droppedCount);
    }

    public async beginSchedule(claim: ScheduledRunClaim): Promise<ScheduleBeginning>
    {
        const schedules = this.tables.schedules;
        const begunCount = await this.translatingMissingTableError(async () =>
            await this.connection.insert(schedules)
                .values({ task: claim.taskKey, job: claim.jobKey, lastRunDueAt: claim.dueAt })
                .onConflict(schedules.task)
                .doNothing()
                .execute()
        );

        return begunCount === 1 ? "begun" : "already-known";
    }

    /**
     * One statement: the claim heads it, and the job is inserted from the
     * row the claim hands back, so there is a job exactly when the claim
     * succeeded. The claim is an upsert that only moves the entry's last
     * run forwards, which is what lets one of several workers win a run,
     * and lets none win a run older than the last one queued, unless the
     * record names a run due after the claim's `staleRecordAfter`, which it
     * replaces. The statement reads the record as it was before the claim,
     * since every part of one statement sees the same snapshot, so it can
     * say whether the record it replaced was stale. Under a race, where
     * another worker changed the record after this statement's snapshot,
     * that answer can describe the record as it was a moment earlier.
     *
     * The payload and the backoff are bound as JSON text and cast, since a
     * value bound into a select list is not typed by a column as a row's
     * value is. A job with no payload keeps SQL NULL, as a push stores it.
     */
    public async pushForScheduledRun(claim: ScheduledRunClaim, envelope: QueuedJobEnvelope): Promise<ScheduledRunPush>
    {
        const { jobs, schedules } = this.tables;
        const payloadText = envelope.payload === null ? null : JSON.stringify(envelope.payload);
        const claimed = this.connection.insert(schedules)
            .values({ task: claim.taskKey, job: claim.jobKey, lastRunDueAt: claim.dueAt })
            .onConflict(schedules.task)
            .doUpdate({
                set: { job: excluded(schedules.job), lastRunDueAt: excluded(schedules.lastRunDueAt) },
                where: schedules.lastRunDueAt.lt(excluded(schedules.lastRunDueAt))
                    .or(schedules.lastRunDueAt.gt(claim.staleRecordAfter)),
            })
            .returning(schedules.task)
            .as("claimed");
        const queued = this.connection.insert(jobs)
            .columns(
                jobs.id,
                jobs.queue,
                jobs.kind,
                jobs.job,
                jobs.payload,
                jobs.attempts,
                jobs.maxAttempts,
                jobs.timeoutMs,
                jobs.backoff,
                jobs.onLeaseLost,
                jobs.runOnce,
                jobs.availableAt,
                jobs.createdAt
            )
            .from(this.connection.from(claimed).select(
                sql<string>`${envelope.id}::uuid`.as("id"),
                sql<string>`${envelope.queue}::text`.as("queue"),
                sql<string>`${envelope.kind}::text`.as("kind"),
                sql<string>`${envelope.job}::text`.as("job"),
                sql<unknown>`${payloadText}::jsonb`.as("payload"),
                sql<number>`${envelope.attempts}::integer`.as("attempts"),
                sql<number>`${envelope.maxAttempts}::integer`.as("maxAttempts"),
                sql<number | null>`${envelope.timeoutMs}::integer`.as("timeoutMs"),
                sql<unknown>`${JSON.stringify(envelope.backoff)}::jsonb`.as("backoff"),
                sql<string>`${envelope.onLeaseLost}::text`.as("onLeaseLost"),
                sql<boolean>`${envelope.runOnce}::boolean`.as("runOnce"),
                sql<Instant>`${envelope.availableAt}::timestamptz`.as("availableAt"),
                sql<Instant>`${envelope.createdAt}::timestamptz`.as("createdAt")
            ))
            .returning(jobs.id)
            .as("queued");
        const recordWasStale = this.connection.from(schedules)
            .select(sql<boolean>`${schedules.lastRunDueAt} > ${claim.staleRecordAfter}::timestamptz`.as("recordWasStale"))
            .where(schedules.task.eq(claim.taskKey))
            .single();

        const queuedRows = await this.translatingMissingTableError(async () =>
            await this.connection.with(claimed, queued)
                .from(queued)
                .select(queued.id, sql<boolean>`coalesce(${recordWasStale}, false)`.as("replacedStaleRecord"))
                .get()
        );
        const queuedRow = queuedRows[0];

        if (queuedRow === undefined)
        {
            return "already-queued";
        }

        return queuedRow.replacedStaleRecord ? "queued-over-later-record" : "queued";
    }

    /** A time as digits, or `null` when it is not finite. */
    private static epochMillisecondsTextOf(column: FragmentInterpolation)
    {
        return sql<string | null>`case
            when isfinite(${column}) then round(extract(epoch from ${column}) * 1000)::bigint::text
        end`;
    }

    private static settlementOf(changedCount: number): LeaseSettlement
    {
        return changedCount === 1 ? "settled" : "lease-lost";
    }

    /**
     * Where `value` binds in a compiled statement, which must be exactly
     * once: anything else means the statement is not the one the plan was
     * written for, and a renewal would bind the wrong values.
     */
    private static onlyPositionOf(parameters: readonly unknown[], value: unknown): number
    {
        const position = parameters.indexOf(value);

        if (position === -1 || parameters.lastIndexOf(value) !== position || parameters.length !== 4)
        {
            throw new Error(
                "The lease renewal statement did not compile to the four parameters its plan binds, so the " +
                "worker cannot renew leases from its lease thread."
            );
        }

        return position;
    }

    /**
     * One statement. It has to work on any row the table can hold, because the
     * oldest row is what every worker picks next, so a row that failed this
     * statement would stop the queue:
     *
     * - The count stops at what the column holds, and the wait is 0 for a time
     *   that is not finite. `JobRowReader` then refuses either row.
     * - Nothing it hands back can fail to decode: the wait stays a string, and
     *   the times are text, or `null` when they are not finite.
     *
     * The wait runs from `available_at` to the same `now` the statement picks
     * by, so it cannot be negative, and it is set only the first time.
     */
    private async reserveFrom(queueName: string | null, workerId: string, lease: Duration): Promise<ReservationResult>
    {
        const jobs = this.tables.jobs;
        const now = Clock.now();
        const candidates = this.connection.from(jobs)
            .select(jobs.id, jobs.reservedBy.as("previousOwner"))
            .where(jobs.availableAt.lte(now))
            .where(jobs.reservedUntil.isNull().or(jobs.reservedUntil.lte(now)));
        const filtered = queueName === null ? candidates : candidates.where(jobs.queue.eq(queueName));
        const picked = filtered
            .orderBy(jobs.availableAt.asc(), jobs.id.asc())
            .limit(1)
            .lockForUpdate({ skipLocked: true })
            .as("picked");

        const row = await this.translatingMissingTableError(async () =>
            await this.connection.with(picked)
                .update(jobs)
                .from(picked)
                .set({
                    attempts: sql<number>`least(${jobs.attempts}, ${QueueValueDomain.MAXIMUM_ATTEMPTS}) + 1`,
                    reservedBy: workerId,
                    reservedAt: now,
                    reservedUntil: now.plus(lease),
                    waitMs: sql<string>`coalesce(${jobs.waitMs}, case
                        when isfinite(${jobs.availableAt})
                        then round(extract(epoch from (${now}::timestamptz - ${jobs.availableAt})) * 1000)::bigint
                        else 0
                    end)`,
                })
                .where(jobs.id.eq(picked.id))
                .returning(
                    jobs.id,
                    jobs.queue,
                    jobs.kind,
                    jobs.job,
                    jobs.payload,
                    jobs.attempts,
                    jobs.maxAttempts,
                    jobs.timeoutMs,
                    jobs.backoff,
                    jobs.onLeaseLost,
                    jobs.runOnce,
                    jobs.waitMs,
                    jobs.lastError,
                    picked.previousOwner.as("previousOwner"),
                    sql<boolean>`${jobs.startedAt} is not null`.as("hasStarted"),
                    DatabaseQueueDriver.epochMillisecondsTextOf(jobs.availableAt).as("availableAtMs"),
                    DatabaseQueueDriver.epochMillisecondsTextOf(jobs.createdAt).as("createdAtMs")
                )
                .first()
        );

        return row === null ? { outcome: "none" } : JobRowReader.read(row, workerId);
    }

    /** The WITH member heading a move: the row, if this lease still holds it. */
    private removedJob(lease: JobLease)
    {
        const jobs = this.tables.jobs;

        return this.connection.delete(jobs)
            .where(jobs.id.eq(lease.jobId))
            .where(jobs.reservedBy.eq(lease.workerId))
            .returning(...QueueTables.jobFieldsOf(jobs))
            .as("removed");
    }

    private async translatingMissingTableError<ResultType>(work: () => Promise<ResultType>): Promise<ResultType>
    {
        try
        {
            return await work();
        }
        catch (failure)
        {
            if (failure instanceof QueryExecutionError && failure.sqlState === DatabaseQueueDriver.UNDEFINED_TABLE_SQL_STATE)
            {
                throw new QueueTablesMissingError(this.queueConnectionName, Object.values(this.names), { cause: failure });
            }

            throw failure;
        }
    }
}
