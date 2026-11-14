import { Instant } from "@voltis/modules/DateTime/Instant";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { InvalidBackoffError } from "@voltis/modules/Job/Errors/InvalidBackoffError";
import type { BackoffPlainData } from "@voltis/modules/Job/Types/BackoffPlainData";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";
import type { ReservedJobRow } from "@voltis/modules/Queue/Drivers/Database/Types/ReservedJobRow";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { JobDisposition } from "@voltis/modules/Queue/Types/JobDisposition";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { ReservationResult } from "@voltis/modules/Queue/Types/ReservationResult";

/**
 * Turns a reserved row into a reservation, judging every field to its domain,
 * since a row comes from outside the process, and rebuilding the result field
 * by field. The payload is the exception: it is passed on as it is, and the
 * job payload codec judges it when the job runs. A row that fails answers
 * `invalid`, naming its columns and never their values, for the worker to
 * fail it.
 *
 * It also says what the worker does with the row, from how its last worker
 * ended.
 */
export class JobRowReader
{
    public static readonly displayName: string = "JobRowReader";

    /**
     * How many times a `runOnce` job that never started may be reclaimed. Each
     * one means a worker was lost between taking the job and starting it, so
     * one reclaimed more often than this is failed without running, and left
     * for a person to look at.
     */
    public static readonly MAXIMUM_RUN_ONCE_RECLAIMS: number = 5;

    /** A job's attempts count one past `maxAttempts` on a crash on the last. */
    private static readonly MAXIMUM_COUNTED_ATTEMPTS: number = QueueValueDomain.MAXIMUM_ATTEMPTS + 1;

    public static read(row: ReservedJobRow, workerId: string): Exclude<ReservationResult, { outcome: "none" }>
    {
        // Not judged: a uuid primary key holds nothing else. The payload is
        // judged later, by the codec.
        const lease: JobLease = { jobId: String(row.id), workerId: workerId };
        const invalidColumns: string[] = [];

        const judgedColumn = <ValueType>(columnName: string, value: ValueType | null): ValueType =>
        {
            if (value === null)
            {
                invalidColumns.push(columnName);
            }

            return value as ValueType;
        };

        const queue = judgedColumn("queue", JobRowReader.readQueue(row.queue));
        const kind = judgedColumn("kind", JobRowReader.readKind(row.kind));
        const job = judgedColumn("job", JobRowReader.readJobKey(row.job));
        const attempts = judgedColumn(
            "attempts",
            JobRowReader.readInteger(row.attempts, 1, JobRowReader.MAXIMUM_COUNTED_ATTEMPTS)
        );
        const maxAttempts = judgedColumn(
            "max_attempts",
            JobRowReader.readInteger(row.maxAttempts, 1, QueueValueDomain.MAXIMUM_ATTEMPTS)
        );
        const timeout = judgedColumn("timeout_ms", JobRowReader.readTimeout(row.timeoutMs));
        const backoff = judgedColumn("backoff", JobRowReader.readBackoff(row.backoff));
        const onLeaseLost = judgedColumn("on_lease_lost", JobRowReader.readOnLeaseLost(row.onLeaseLost));
        const runOnce = judgedColumn("run_once", JobRowReader.readBoolean(row.runOnce));
        const hasStarted = judgedColumn("started_at", JobRowReader.readBoolean(row.hasStarted));
        const waitMs = judgedColumn("wait_ms", JobRowReader.readDigits(row.waitMs));
        const lastError = judgedColumn("last_error", JobRowReader.readOptionalText(row.lastError));
        const previousOwner = judgedColumn("reserved_by", JobRowReader.readOptionalText(row.previousOwner));
        const availableAt = judgedColumn("available_at", JobRowReader.readEpochText(row.availableAtMs));
        const createdAt = judgedColumn("created_at", JobRowReader.readEpochText(row.createdAtMs));

        if (invalidColumns.length > 0)
        {
            return {
                outcome: "invalid",
                lease: lease,
                problem: `The row holds values outside their domains in: ${invalidColumns.join(", ")}.`,
            };
        }

        const envelope: QueuedJobEnvelope = {
            id: lease.jobId,
            queue: queue,
            kind: kind,
            job: job,
            payload: row.payload as JobPayloadValue,
            attempts: attempts,
            maxAttempts: maxAttempts,
            timeoutMs: timeout.milliseconds,
            backoff: backoff,
            onLeaseLost: onLeaseLost,
            runOnce: runOnce,
            availableAt: availableAt,
            createdAt: createdAt,
        };

        return {
            outcome: "reserved",
            reservation: {
                lease: lease,
                envelope: envelope,
                previousOwner: previousOwner.text,
                waitMs: waitMs,
                lastError: lastError.text,
                hasStarted: hasStarted,
                disposition: JobRowReader.dispositionOf(envelope, previousOwner.text !== null, hasStarted),
            },
        };
    }

    /**
     * What a worker does with a job it just reserved. A `runOnce` job is
     * judged by whether it started, which its attempts cannot say: a worker
     * lost before the start never ran it. The rule belongs to no one store,
     * so any driver that reserves jobs answers with it.
     */
    public static dispositionOf(envelope: QueuedJobEnvelope, wasReclaimed: boolean, hasStarted: boolean): JobDisposition
    {
        if (envelope.runOnce)
        {
            if (hasStarted)
            {
                return { action: "fail", reason: "run-once-started" };
            }

            return envelope.attempts > JobRowReader.MAXIMUM_RUN_ONCE_RECLAIMS + 1
                ? { action: "fail", reason: "run-once-reclaims-used" }
                : { action: "run" };
        }

        if (envelope.attempts > envelope.maxAttempts)
        {
            return { action: "fail", reason: "attempts-used" };
        }

        return wasReclaimed && envelope.onLeaseLost === LeaseLost.Fail
            ? { action: "fail", reason: "lease-lost" }
            : { action: "run" };
    }

    private static readQueue(value: unknown): string | null
    {
        return QueueValueDomain.QUEUE_NAME.accepts(value) ? value as string : null;
    }

    private static readKind(value: unknown): QueuedJobEnvelope["kind"] | null
    {
        return value === "job" || value === "listener" || value === "framework" ? value : null;
    }

    private static readJobKey(value: unknown): string | null
    {
        return typeof value === "string" && value.length > 0 ? value : null;
    }

    private static readInteger(value: unknown, minimum: number, maximum: number): number | null
    {
        return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
            ? value
            : null;
    }

    /** Wrapped, because `null` here is a legal value: no limit. */
    private static readTimeout(value: unknown): { readonly milliseconds: number | null } | null
    {
        if (value === null)
        {
            return { milliseconds: null };
        }

        const milliseconds = JobRowReader.readInteger(value, 1, QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS);

        return milliseconds === null ? null : { milliseconds: milliseconds };
    }

    private static readBackoff(value: unknown): BackoffPlainData | null
    {
        try
        {
            return Backoff.fromPlainData(value).toPlainData();
        }
        catch (backoffError)
        {
            if (backoffError instanceof InvalidBackoffError)
            {
                return null;
            }

            throw backoffError;
        }
    }

    private static readOnLeaseLost(value: unknown): LeaseLost | null
    {
        return value === LeaseLost.Retry || value === LeaseLost.Fail ? value : null;
    }

    private static readBoolean(value: unknown): boolean | null
    {
        return typeof value === "boolean" ? value : null;
    }

    private static readDigits(value: unknown): number | null
    {
        if (typeof value !== "string" || /^\d+$/.test(value) === false)
        {
            return null;
        }

        const milliseconds = Number(value);

        return Number.isSafeInteger(milliseconds) ? milliseconds : null;
    }

    /** Wrapped, because `null` here is a legal value: no text. */
    private static readOptionalText(value: unknown): { readonly text: string | null } | null
    {
        return value === null || typeof value === "string" ? { text: value } : null;
    }

    private static readEpochText(value: unknown): Instant | null
    {
        if (typeof value !== "string" || /^-?\d+$/.test(value) === false)
        {
            return null;
        }

        const epochMilliseconds = Number(value);

        return Math.abs(epochMilliseconds) <= QueueValueDomain.MAXIMUM_EPOCH_MS
            ? Instant.fromEpochMilliseconds(epochMilliseconds)
            : null;
    }
}
