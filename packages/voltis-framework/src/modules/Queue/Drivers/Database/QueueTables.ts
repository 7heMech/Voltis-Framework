import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { boolean } from "@voltis/modules/Database/Schema/Helpers/boolean";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import type { QueueTableNames } from "@voltis/modules/Queue/Config/QueueConfig";
import type { JobFieldName } from "@voltis/modules/Queue/Drivers/Database/Types/JobFieldName";
import type { ResolvedQueueTableNames } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";

/**
 * The tables a database queue connection keeps, declared at runtime because an
 * app can name them. `QueueSchemaSql` writes the SQL that creates them.
 *
 * `wait_ms` is a plain `bigint()`, which arrives as a string, because
 * `JobRowReader` judges it: a value the driver refused to decode would fail a
 * reservation after it had taken its lease, on every reclaim, with no worker
 * ever seeing the row to fail it.
 */
export class QueueTables
{
    public static readonly displayName: string = "QueueTables";

    public static readonly DEFAULT_NAMES: ResolvedQueueTableNames = {
        jobs: "jobs",
        failed: "failed_jobs",
        finished: "finished_jobs",
        schedules: "job_schedules",
    };

    public static resolveNames(configuredNames: QueueTableNames | undefined): ResolvedQueueTableNames
    {
        return { ...QueueTables.DEFAULT_NAMES, ...configuredNames };
    }

    public static declare(names: ResolvedQueueTableNames)
    {
        return {
            jobs: table(names.jobs, QueueTables.jobColumns()),
            failed: table(names.failed, {
                ...QueueTables.jobColumns(),
                failureKind: text("failure_kind"),
                errorClass: text("error_class"),
                errorMessage: text("error_message"),
                errorStack: text("error_stack").nullable(),
                failedAt: timestamptz(3, "failed_at"),
            }),
            finished: table(names.finished, {
                ...QueueTables.jobColumns(),
                durationMs: bigint("duration_ms").asNumber(),
                finishedAt: timestamptz(3, "finished_at"),
            }),
            /**
             * One row per scheduled entry. `task` is the entry's stable key,
             * `job` its job class's key, and `last_run_due_at` the time the
             * last run a worker queued was due: when it was scheduled for,
             * never when it was queued.
             */
            schedules: table(names.schedules, {
                task: text().primaryKey(),
                job: text(),
                lastRunDueAt: timestamptz(3, "last_run_due_at"),
            }),
        };
    }

    /**
     * A job's fields, in the order the moves between the tables list them, so
     * a row keeps every field as it moves.
     */
    public static jobFieldsOf<Source extends Readonly<Record<JobFieldName, unknown>>>(source: Source): readonly [
        Source["id"],
        Source["queue"],
        Source["kind"],
        Source["job"],
        Source["payload"],
        Source["attempts"],
        Source["maxAttempts"],
        Source["timeoutMs"],
        Source["backoff"],
        Source["onLeaseLost"],
        Source["runOnce"],
        Source["availableAt"],
        Source["reservedAt"],
        Source["reservedUntil"],
        Source["reservedBy"],
        Source["startedAt"],
        Source["waitMs"],
        Source["lastError"],
        Source["createdAt"],
    ]
    {
        return [
            source.id,
            source.queue,
            source.kind,
            source.job,
            source.payload,
            source.attempts,
            source.maxAttempts,
            source.timeoutMs,
            source.backoff,
            source.onLeaseLost,
            source.runOnce,
            source.availableAt,
            source.reservedAt,
            source.reservedUntil,
            source.reservedBy,
            source.startedAt,
            source.waitMs,
            source.lastError,
            source.createdAt,
        ] as const;
    }

    private static jobColumns()
    {
        return {
            id: uuid().primaryKey(),
            queue: text(),
            kind: text(),
            job: text(),
            payload: jsonb().nullable(),
            attempts: integer(),
            maxAttempts: integer("max_attempts"),
            timeoutMs: integer("timeout_ms").nullable(),
            backoff: jsonb(),
            onLeaseLost: text("on_lease_lost"),
            runOnce: boolean("run_once"),
            availableAt: timestamptz(3, "available_at"),
            reservedAt: timestamptz(3, "reserved_at").nullable(),
            reservedUntil: timestamptz(3, "reserved_until").nullable(),
            reservedBy: text("reserved_by").nullable(),
            startedAt: timestamptz(3, "started_at").nullable(),
            waitMs: bigint("wait_ms").nullable(),
            lastError: text("last_error").nullable(),
            createdAt: timestamptz(3, "created_at"),
        };
    }
}
