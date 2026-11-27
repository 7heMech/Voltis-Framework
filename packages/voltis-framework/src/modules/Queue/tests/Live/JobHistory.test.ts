import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";
import { DatabaseJobHistory } from "@voltis/modules/Queue/History/DatabaseJobHistory";
import { FinishedJobPruning } from "@voltis/modules/Queue/History/FinishedJobPruning";
import { UnservedWork } from "@voltis/modules/Queue/History/UnservedWork";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { QueueSizeRow } from "@voltis/modules/Queue/Types/QueueStatsSnapshot";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LiveQueueStore } from "@voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * What became of a connection's jobs, read and changed through
 * `DatabaseJobHistory` against real Postgres: the failed jobs `queue:failed`
 * lists, the retry `queue:retry` makes, the snapshot `queue:stats` shows,
 * the record of each schedule entry's last run, the prune that keeps the
 * finished jobs table to its retention, and `FinishedJobPruning`'s test of
 * whether that prune has fallen behind.
 *
 * Rows reach the tables the way a worker puts them there, through the
 * database driver, wherever a case is about a job's life. Where a case is
 * about how many rows a statement handles, or about a value only someone
 * editing a row could write, they are inserted by hand through the
 * harness's own connection, which is also what every read of the tables
 * goes through.
 *
 * The framework clock is frozen, so every time a row is given, and every
 * age and wait worked out from one, is exact.
 *
 * Runs only under the open gate (`bun run test:queue:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_job_history" });

const NOW: Instant = Instant.fromIso("2026-11-11T12:00:00.000Z");

const WORKER_ID = "voltis-live-history-worker";

const LEASE: Duration = Duration.ofMinutes(5);

/** One more than the most parameters one Postgres statement can bind. */
const PAST_THE_BIND_LIMIT = 65_536;

/** How long finished jobs are kept in the pruning cases. */
const RETENTION: Duration = Duration.ofDays(1);

const QUEUE_CONFIG: QueueConfigShape = {
    default: "database",
    connections: {
        database: { driver: "database", connection: "primary" },
    },
    finishedJobs: { enabled: true, retention: RETENTION },
};

let store: LiveQueueStore | null = null;

function requireStore(): LiveQueueStore
{
    if (store === null)
    {
        throw new Error("The live queue store was not opened: the gate is closed, or beforeAll() failed.");
    }

    return store;
}

function requireHistory(): DatabaseJobHistory
{
    return requireStore().history;
}

/** Freezes the framework clock at `instant`, which every time the driver and the history work with is read from. */
function freezeClockAt(instant: Instant): void
{
    Clock.bind(new FrozenClock(instant));
}

/** The instant `milliseconds` before `NOW`. */
function beforeNow(milliseconds: number): Instant
{
    return NOW.minus(Duration.ofMilliseconds(milliseconds));
}

/** Reserves the oldest ready job on `queueName` for `workerId`, and fails the case unless it is the job `jobId`. */
async function reserveExactly(jobId: string, queueName: string, workerId: string = WORKER_ID, lease: Duration = LEASE): Promise<void>
{
    const reservation = TestJobEnvelopes.reservationOf(
        await requireStore().driver.reserve({ kind: "named", queues: [queueName] }, workerId, lease)
    );

    if (reservation.lease.jobId !== jobId)
    {
        throw new Error(`The driver reserved job ${reservation.lease.jobId}, not job ${jobId}.`);
    }
}

/**
 * Takes `envelope` through a worker's path into the failed jobs table, at
 * the frozen clock's time: pushed, reserved, its start claimed when
 * `claimsStart`, then failed as `kind`.
 */
async function failThroughDriver(
    envelope: QueuedJobEnvelope,
    kind: JobFailureKind,
    options: { readonly claimsStart?: boolean; readonly errorMessage?: string } = {}
): Promise<void>
{
    const driver = requireStore().driver;
    const lease = { jobId: envelope.id, workerId: WORKER_ID };

    await driver.push(envelope);
    await reserveExactly(envelope.id, envelope.queue);

    if (options.claimsStart === true)
    {
        expect(await driver.claimStart(lease)).toBe("claimed");
    }

    expect(await driver.fail(lease, {
        kind: kind,
        errorClass: "ParcelLabelError",
        errorMessage: options.errorMessage ?? "The parcel's label could not be printed.",
        errorStack: "ParcelLabelError: The parcel's label could not be printed.\n    at print",
        countAttempt: true,
    })).toBe("settled");
}

/** A job that may run only once, as `runOnce` stores one: one attempt, failed rather than retried when its lease is lost. */
function runOnceEnvelope(sequence: number): QueuedJobEnvelope
{
    return TestJobEnvelopes.of({
        id: TestJobEnvelopes.idAt(sequence),
        runOnce: true,
        maxAttempts: 1,
        onLeaseLost: LeaseLost.Fail,
    });
}

/**
 * Inserts `count` failed jobs on queue `bulk` with one statement through
 * the harness's own connection, the first `runOnceCount` of them
 * `runOnce` jobs, for the cases about how many rows one statement
 * handles.
 */
async function insertFailedRows(count: number, runOnceCount: number): Promise<void>
{
    await harness.adminExecute(
        `insert into ${requireStore().qualifiedName("failed")} (
            id, queue, kind, job, payload, attempts, max_attempts, timeout_ms, backoff, on_lease_lost, run_once,
            available_at, created_at, failure_kind, error_class, error_message, failed_at
        )
        select gen_random_uuid(), 'bulk', 'job', $1, jsonb_build_object('n', n), 3, 3, null,
            '{"kind":"fixed","everyMs":1000}'::jsonb, 'retry', n <= $2::integer,
            $3::timestamptz, $3::timestamptz, 'failed', 'BulkFailure', 'A failure inserted in bulk.', $3::timestamptz
        from generate_series(1, $4::integer) as n`,
        [TestJobEnvelopes.JOB_KEY, runOnceCount, NOW, count]
    );
}

/**
 * Inserts `count` finished jobs with one statement through the harness's
 * own connection, numbered from 1 in their payload: job `n` finished `n`
 * milliseconds before `newestFinishedAt`, so the highest number is the
 * oldest.
 */
async function insertFinishedRows(count: number, newestFinishedAt: Instant): Promise<void>
{
    await harness.adminExecute(
        `insert into ${requireStore().qualifiedName("finished")} (
            id, queue, kind, job, payload, attempts, max_attempts, timeout_ms, backoff, on_lease_lost, run_once,
            available_at, created_at, duration_ms, finished_at
        )
        select gen_random_uuid(), 'bulk', 'job', $1, jsonb_build_object('n', n), 1, 3, null,
            '{"kind":"fixed","everyMs":1000}'::jsonb, 'retry', false,
            $2::timestamptz, $2::timestamptz, 5, $2::timestamptz - n * interval '1 millisecond'
        from generate_series(1, $3::integer) as n`,
        [TestJobEnvelopes.JOB_KEY, newestFinishedAt, count]
    );
}

/**
 * A time a hand-inserted row holds: an instant, bound as a parameter, or
 * the text of a timestamptz no instant can be, such as `infinity`.
 */
type RowTime = Instant | "infinity" | "-infinity" | "275760-09-13 00:00:00.001+00" | "4713-01-01 00:00:00+00 BC";

/** The SQL a row time is written with: the parameter at `position` when it is an instant. */
function rowTimeSql(rowTime: RowTime, position: number): string
{
    return rowTime instanceof Instant ? `$${position}::timestamptz` : `'${rowTime}'::timestamptz`;
}

/** The parameters a row time adds: the instant itself, or none for a literal. */
function rowTimeParameters(rowTime: RowTime): readonly Instant[]
{
    return rowTime instanceof Instant ? [rowTime] : [];
}

/** Inserts one finished job through the harness's own connection, finished at `finishedAt`. */
async function insertFinishedRowAt(finishedAt: RowTime, label: string): Promise<void>
{
    await harness.adminExecute(
        `insert into ${requireStore().qualifiedName("finished")} (
            id, queue, kind, job, payload, attempts, max_attempts, timeout_ms, backoff, on_lease_lost, run_once,
            available_at, created_at, duration_ms, finished_at
        )
        values (gen_random_uuid(), 'default', 'job', $1, jsonb_build_object('label', $2::text), 1, 3, null,
            '{"kind":"fixed","everyMs":1000}'::jsonb, 'retry', false, $3::timestamptz, $3::timestamptz, 5, ${rowTimeSql(finishedAt, 4)})`,
        [TestJobEnvelopes.JOB_KEY, label, NOW, ...rowTimeParameters(finishedAt)]
    );
}

/** The lowest and highest job numbers left in the finished jobs table, and how many there are. */
async function finishedNumbersLeft(): Promise<{ readonly count: number; readonly lowest: number | null; readonly highest: number | null }>
{
    const result = await harness.adminExecute(
        `select count(*)::int as count, min((payload->>'n')::int) as lowest, max((payload->>'n')::int) as highest
        from ${requireStore().qualifiedName("finished")}`
    );
    const row = result.rows[0] ?? {};

    return { count: row["count"] as number, lowest: row["lowest"] as number | null, highest: row["highest"] as number | null };
}

/** Records a schedule entry's last run through the harness's own connection, due at `lastRunDueAt`. */
async function recordScheduledRun(taskKey: string, lastRunDueAt: RowTime): Promise<void>
{
    await harness.adminExecute(
        `insert into ${requireStore().qualifiedName("schedules")} (task, job, last_run_due_at) values ($1, $2, ${rowTimeSql(lastRunDueAt, 3)})`,
        [taskKey, TestJobEnvelopes.JOB_KEY, ...rowTimeParameters(lastRunDueAt)]
    );
}

/** The one queue size row `queueName` has in a snapshot; fails the case when it has none. */
function sizeOf(queues: readonly QueueSizeRow[], queueName: string): QueueSizeRow
{
    const size = queues.find((queueSize) => queueSize.queue === queueName);

    if (size === undefined)
    {
        throw new Error(`The snapshot has no row for queue '${queueName}'.`);
    }

    return size;
}

function queueSettings(): QueueSettings
{
    return QueueSettings.fromConfig(QUEUE_CONFIG, false, null);
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-history" });
});

afterAll(async () =>
{
    await store?.close();
    await harness.stop();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    freezeClockAt(NOW);

    await requireStore().empty();
});

afterEach(() =>
{
    resetBoundClock();
});

describe("failedJobs(): what queue:failed lists", () =>
{
    // The newer failure has the lower id, so the order is by the time of
    // the failure and could not come from the id alone.
    liveTest("lists the newest failures first, each with the fields its row holds, read back as their types", async () =>
    {
        freezeClockAt(beforeNow(60_000));
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "labels" }), JobFailureKind.Failed);
        freezeClockAt(beforeNow(30_000));
        await failThroughDriver(runOnceEnvelope(1), JobFailureKind.OutcomeUnknown, { claimsStart: true, errorMessage: "lost" });
        freezeClockAt(NOW);

        const { jobs: failedJobs, hasMore } = await requireHistory().failedJobs({ onlyOutcomeUnknown: false, limit: 10 });

        expect(hasMore).toBe(false);
        expect(failedJobs.map((failedJob) => failedJob.id)).toEqual([TestJobEnvelopes.idAt(1), TestJobEnvelopes.idAt(2)]);
        expect(failedJobs[1]).toMatchObject({
            id: TestJobEnvelopes.idAt(2),
            queue: "labels",
            kind: "job",
            job: TestJobEnvelopes.JOB_KEY,
            attempts: 1,
            runOnce: false,
            failureKind: JobFailureKind.Failed,
            errorClass: "ParcelLabelError",
            errorMessage: "The parcel's label could not be printed.",
        });
        expect(failedJobs[0]).toMatchObject({ runOnce: true, failureKind: JobFailureKind.OutcomeUnknown, errorMessage: "lost" });
        expect(failedJobs[1]?.failedAt?.equals(beforeNow(60_000))).toBe(true);
        expect(failedJobs[0]?.failedAt?.equals(beforeNow(30_000))).toBe(true);
    });

    liveTest("failures recorded at the same instant are listed by id, the later id first, so the order never changes between reads", async () =>
    {
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(10) }), JobFailureKind.Failed);
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(12) }), JobFailureKind.Failed);
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(11) }), JobFailureKind.Failed);

        const { jobs: failedJobs } = await requireHistory().failedJobs({ onlyOutcomeUnknown: false, limit: 10 });

        expect(failedJobs.map((failedJob) => failedJob.id)).toEqual([
            TestJobEnvelopes.idAt(12),
            TestJobEnvelopes.idAt(11),
            TestJobEnvelopes.idAt(10),
        ]);
    });

    liveTest("onlyOutcomeUnknown narrows the list to the jobs whose worker was lost after they may have started, which `--unknown` shows", async () =>
    {
        freezeClockAt(beforeNow(3_000));
        await failThroughDriver(runOnceEnvelope(1), JobFailureKind.OutcomeUnknown, { claimsStart: true });
        freezeClockAt(beforeNow(2_000));
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }), JobFailureKind.Failed);
        freezeClockAt(beforeNow(1_000));
        await failThroughDriver(runOnceEnvelope(3), JobFailureKind.OutcomeUnknown, { claimsStart: true });

        const { jobs: unknownOutcomes } = await requireHistory().failedJobs({ onlyOutcomeUnknown: true, limit: 10 });

        expect(unknownOutcomes.map((failedJob) => failedJob.id)).toEqual([TestJobEnvelopes.idAt(3), TestJobEnvelopes.idAt(1)]);
        expect(unknownOutcomes.every((failedJob) => failedJob.failureKind === JobFailureKind.OutcomeUnknown)).toBe(true);
    });

    liveTest("the limit keeps the newest failures and says older ones were left out, and a limit the failures exactly fill says none were", async () =>
    {
        // Job 1 failed last and job 3 first, so the newest two are 1 and 2.
        for (const sequence of [1, 2, 3])
        {
            freezeClockAt(beforeNow(sequence * 1_000));
            await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(sequence) }), JobFailureKind.Failed);
        }

        const newestTwo = await requireHistory().failedJobs({ onlyOutcomeUnknown: false, limit: 2 });
        const exactlyAll = await requireHistory().failedJobs({ onlyOutcomeUnknown: false, limit: 3 });
        const largestLimit = await requireHistory().failedJobs({ onlyOutcomeUnknown: false, limit: Number.MAX_SAFE_INTEGER });

        expect(newestTwo.jobs.map((failedJob) => failedJob.id)).toEqual([TestJobEnvelopes.idAt(1), TestJobEnvelopes.idAt(2)]);
        expect(newestTwo.hasMore).toBe(true);
        expect(exactlyAll.jobs).toHaveLength(3);
        expect(exactlyAll.hasMore).toBe(false);
        expect(largestLimit.jobs).toHaveLength(3);
        expect(largestLimit.hasMore).toBe(false);
    });

    // Regression: the failure time was read as an Instant, so one row whose
    // time no date can hold failed the whole read, and queue:failed listed
    // nothing.
    liveTest.each([
        ["infinity"],
        ["-infinity"],
        ["275760-09-13 00:00:00.001+00"],
    ] as const)("a failure time edited to %s reads as null, and the rest of that row and every other row still read", async (rowTime) =>
    {
        freezeClockAt(beforeNow(2_000));
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }), JobFailureKind.Failed);
        freezeClockAt(beforeNow(1_000));
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "edited" }), JobFailureKind.Failed);
        freezeClockAt(NOW);
        await harness.adminExecute(
            `update ${requireStore().qualifiedName("failed")} set failed_at = ${rowTimeSql(rowTime, 2)} where id = $1`,
            [TestJobEnvelopes.idAt(2)]
        );

        const { jobs: failedJobs } = await requireHistory().failedJobs({ onlyOutcomeUnknown: false, limit: 10 });
        const editedJob = failedJobs.find((failedJob) => failedJob.id === TestJobEnvelopes.idAt(2));
        const untouchedJob = failedJobs.find((failedJob) => failedJob.id === TestJobEnvelopes.idAt(1));

        expect(failedJobs).toHaveLength(2);
        expect(editedJob).toMatchObject({ queue: "edited", failureKind: JobFailureKind.Failed, failedAt: null });
        expect(untouchedJob?.failedAt?.equals(beforeNow(2_000))).toBe(true);
    });

    liveTest("a failure time in 4713 BC, near the earliest Postgres stores, is read back as that instant, since a date can hold it", async () =>
    {
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }), JobFailureKind.Failed);
        await harness.adminExecute(
            `update ${requireStore().qualifiedName("failed")} set failed_at = ${rowTimeSql("4713-01-01 00:00:00+00 BC", 2)} where id = $1`,
            [TestJobEnvelopes.idAt(1)]
        );

        const { jobs: failedJobs } = await requireHistory().failedJobs({ onlyOutcomeUnknown: false, limit: 10 });

        expect(failedJobs[0]?.failedAt?.equals(Instant.fromIso("-004712-01-01T00:00:00.000Z"))).toBe(true);
    });
});

describe("retry(ids): putting named failed jobs back to wait as new", () =>
{
    liveTest("a retried job waits again with no attempts used, no wait, no lease and no error, keeping its id, payload, options and the time it was first queued", async () =>
    {
        const queuedAt = beforeNow(3_600_000);
        const envelope = TestJobEnvelopes.of({
            id: TestJobEnvelopes.idAt(1),
            queue: "labels",
            payload: { parcelId: "parcel-1" },
            maxAttempts: 5,
            timeoutMs: 30_000,
            backoff: { kind: "fixed", everyMs: 2_500 },
            onLeaseLost: LeaseLost.Fail,
            availableAt: queuedAt,
            createdAt: queuedAt,
        });

        const driver = requireStore().driver;
        const lease = { jobId: envelope.id, workerId: WORKER_ID };

        // Reserved ten minutes after it was queued, released with an error,
        // then reserved again and failed, so the failed row carries a wait,
        // two attempts, a lease and the last error for the retry to clear.
        freezeClockAt(beforeNow(3_000_000));
        await driver.push(envelope);
        await reserveExactly(envelope.id, "labels");
        expect(await driver.release(lease, { availableAt: beforeNow(2_700_000), lastError: "The first attempt failed.", countAttempt: true })).toBe("settled");
        freezeClockAt(beforeNow(2_700_000));
        await reserveExactly(envelope.id, "labels");
        expect(await driver.fail(lease, { kind: JobFailureKind.Failed, errorClass: "ParcelLabelError", errorMessage: "failed", errorStack: null, countAttempt: true })).toBe("settled");

        const failedRow = (await requireStore().rowsOf("failed", "id"))[0] ?? {};

        expect([failedRow["attempts"], failedRow["wait_ms"], failedRow["reserved_by"], failedRow["last_error"]]).toEqual([
            2,
            "600000",
            WORKER_ID,
            "The first attempt failed.",
        ]);

        freezeClockAt(NOW);

        expect(await requireHistory().retry([envelope.id], { force: false })).toEqual({ retried: 1, skippedRunOnce: 0, notFound: [] });
        expect(await requireStore().countOf("failed")).toBe(0);

        const retriedRows = await requireStore().rowsOf("jobs", "id");

        expect(retriedRows).toHaveLength(1);
        expect(retriedRows[0]).toMatchObject({
            id: envelope.id,
            queue: "labels",
            kind: "job",
            job: TestJobEnvelopes.JOB_KEY,
            payload: { parcelId: "parcel-1" },
            attempts: 0,
            max_attempts: 5,
            timeout_ms: 30_000,
            backoff: { kind: "fixed", everyMs: 2_500 },
            on_lease_lost: LeaseLost.Fail,
            run_once: false,
            reserved_at: null,
            reserved_until: null,
            reserved_by: null,
            started_at: null,
            wait_ms: null,
            last_error: null,
        });
        expect((retriedRows[0]?.["available_at"] as Instant).equals(NOW)).toBe(true);
        expect((retriedRows[0]?.["created_at"] as Instant).equals(queuedAt)).toBe(true);
    });

    liveTest("the worker that next takes a retried job reads the time it was first queued, unchanged, and a wait counted from the retry", async () =>
    {
        const queuedAt = beforeNow(3_600_000);
        const envelope = TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), availableAt: queuedAt, createdAt: queuedAt });

        freezeClockAt(beforeNow(3_000_000));
        await failThroughDriver(envelope, JobFailureKind.Failed);
        freezeClockAt(NOW);
        await requireHistory().retry([envelope.id], { force: false });
        freezeClockAt(NOW.plus(Duration.ofSeconds(90)));

        const reservation = TestJobEnvelopes.reservationOf(
            await requireStore().driver.reserve({ kind: "every-queue" }, WORKER_ID, LEASE)
        );

        expect(reservation.envelope.createdAt.equals(queuedAt)).toBe(true);
        expect(reservation.waitMs).toBe(90_000);
        expect([reservation.envelope.attempts, reservation.lastError, reservation.previousOwner]).toEqual([1, null, null]);
    });

    liveTest("a runOnce job is left where it is without force, counted as skipped, since it may already have taken effect", async () =>
    {
        await failThroughDriver(runOnceEnvelope(1), JobFailureKind.OutcomeUnknown, { claimsStart: true });

        expect(await requireHistory().retry([TestJobEnvelopes.idAt(1)], { force: false })).toEqual({
            retried: 0,
            skippedRunOnce: 1,
            notFound: [],
        });
        expect(await requireStore().countOf("failed")).toBe(1);
        expect(await requireStore().countOf("jobs")).toBe(0);
    });

    liveTest("force puts a runOnce job back still runOnce, with its claimed start cleared, so it can claim its one start again", async () =>
    {
        await failThroughDriver(runOnceEnvelope(1), JobFailureKind.OutcomeUnknown, { claimsStart: true });

        const failedRow = (await requireStore().rowsOf("failed", "id"))[0] ?? {};

        expect(failedRow["started_at"]).toBeInstanceOf(Instant);
        expect(await requireHistory().retry([TestJobEnvelopes.idAt(1)], { force: true })).toEqual({
            retried: 1,
            skippedRunOnce: 0,
            notFound: [],
        });

        const retriedRow = (await requireStore().rowsOf("jobs", "id"))[0] ?? {};

        expect([retriedRow["run_once"], retriedRow["started_at"], retriedRow["attempts"], retriedRow["max_attempts"]]).toEqual([true, null, 0, 1]);

        await reserveExactly(TestJobEnvelopes.idAt(1), "default");

        expect(await requireStore().driver.claimStart({ jobId: TestJobEnvelopes.idAt(1), workerId: WORKER_ID })).toBe("claimed");
    });

    liveTest("an id that holds no failed job is named as not found, malformed ones included, in the order given, while the ids that do are retried, whatever their case", async () =>
    {
        // An id with hex letters in it, so its upper-case spelling differs.
        const failedId = TestJobEnvelopes.idAt(0xabcdef);
        const queuedId = TestJobEnvelopes.idAt(0xabcdf0);

        expect(failedId.toUpperCase()).not.toBe(failedId);

        await failThroughDriver(TestJobEnvelopes.of({ id: failedId }), JobFailureKind.Failed);
        await requireStore().driver.push(TestJobEnvelopes.of({ id: queuedId }));

        // A malformed id is never bound, so none of them can fail the
        // statement: Postgres would refuse every malformed one here but the
        // braced form, which it would read as the very uuid inside it.
        const selection = [
            "not-a-uuid",
            failedId.toUpperCase(),
            `${TestJobEnvelopes.idAt(3)}`,
            queuedId,
            `${failedId}\n`,
            `{${failedId}}`,
            "",
            "01970000-0000-7000-8000-00000000000\u0661",
        ];

        expect(await requireHistory().retry(selection, { force: false })).toEqual({
            retried: 1,
            skippedRunOnce: 0,
            notFound: selection.filter((id) => id !== failedId.toUpperCase()),
        });
        expect((await requireStore().rowsOf("jobs", "id")).map((row) => row["id"])).toEqual([failedId, queuedId]);
    });

    liveTest("a selection of only malformed ids, and an empty one, retry nothing and change nothing", async () =>
    {
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }), JobFailureKind.Failed);

        expect(await requireHistory().retry(["nope", "'; drop table jobs; --"], { force: true })).toEqual({
            retried: 0,
            skippedRunOnce: 0,
            notFound: ["nope", "'; drop table jobs; --"],
        });
        expect(await requireHistory().retry([], { force: false })).toEqual({ retried: 0, skippedRunOnce: 0, notFound: [] });
        expect(await requireStore().countOf("failed")).toBe(1);
    });

    liveTest("an id named twice is retried once", async () =>
    {
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }), JobFailureKind.Failed);

        expect(await requireHistory().retry([TestJobEnvelopes.idAt(1), TestJobEnvelopes.idAt(1)], { force: false })).toEqual({
            retried: 1,
            skippedRunOnce: 0,
            notFound: [],
        });
        expect(await requireStore().countOf("jobs")).toBe(1);
    });

    liveTest("the move back is one statement, so a retry the jobs table refuses leaves the failed job where it was, never removed and lost", async () =>
    {
        const jobId = TestJobEnvelopes.idAt(1);

        await failThroughDriver(TestJobEnvelopes.of({ id: jobId }), JobFailureKind.Failed);

        // A job of the same id already waiting, as only someone editing the
        // tables could arrange, so the INSERT half of the move is refused.
        await requireStore().driver.push(TestJobEnvelopes.of({ id: jobId, queue: "copied" }));

        const refusal = await FailureCapture.rejection(async () => await requireHistory().retry([jobId], { force: false }), UniqueViolationError);

        expect(refusal.constraintName).toBe("jobs_pkey");
        expect(await requireStore().countOf("failed")).toBe(1);
        expect((await requireStore().rowsOf("jobs", "id")).map((row) => row["queue"])).toEqual(["copied"]);
    });
});

describe("retry(\"all\"): putting every failed job back to wait", () =>
{
    liveTest("every failed job goes back but the runOnce ones, which are counted as skipped and stay, unless forced", async () =>
    {
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }), JobFailureKind.Failed);
        await failThroughDriver(runOnceEnvelope(2), JobFailureKind.OutcomeUnknown, { claimsStart: true });
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3), queue: "labels" }), JobFailureKind.Failed);

        expect(await requireHistory().retry("all", { force: false })).toEqual({ retried: 2, skippedRunOnce: 1, notFound: [] });
        expect((await requireStore().rowsOf("failed", "id")).map((row) => row["id"])).toEqual([TestJobEnvelopes.idAt(2)]);
        expect(await requireHistory().retry("all", { force: true })).toEqual({ retried: 1, skippedRunOnce: 0, notFound: [] });
        expect(await requireStore().countOf("failed")).toBe(0);
        expect(await requireStore().countOf("jobs")).toBe(3);
    });

    liveTest("with no failed job, it retries nothing", async () =>
    {
        expect(await requireHistory().retry("all", { force: false })).toEqual({ retried: 0, skippedRunOnce: 0, notFound: [] });
    });

    liveTest("more failed jobs than one statement could bind ids for go back in one statement, keeping when each was first queued", async () =>
    {
        const runOnceCount = 3;
        const connection = requireStore().connection;

        await insertFailedRows(PAST_THE_BIND_LIMIT, runOnceCount);
        freezeClockAt(NOW.plus(Duration.ofMinutes(5)));

        const deleteSpy = spyOn(connection, "delete");
        const withSpy = spyOn(connection, "with");

        try
        {
            expect(await requireHistory().retry("all", { force: false })).toEqual({
                retried: PAST_THE_BIND_LIMIT - runOnceCount,
                skippedRunOnce: runOnceCount,
                notFound: [],
            });
            expect([deleteSpy.mock.calls.length, withSpy.mock.calls.length]).toEqual([1, 1]);
        }
        finally
        {
            deleteSpy.mockRestore();
            withSpy.mockRestore();
        }

        const summary = await harness.adminExecute(
            `select count(*)::int as count,
                count(*) filter (where created_at = $1::timestamptz and available_at = $2::timestamptz and attempts = 0)::int as as_new
            from ${requireStore().qualifiedName("jobs")}`,
            [NOW, NOW.plus(Duration.ofMinutes(5))]
        );

        expect(summary.rows[0]).toEqual({ count: PAST_THE_BIND_LIMIT - runOnceCount, as_new: PAST_THE_BIND_LIMIT - runOnceCount });
        expect(await requireStore().countOf("failed")).toBe(runOnceCount);
    }, 60_000);
});

describe("retryJobsNamed(): putting every failed job of one class back to wait", () =>
{
    /** Class keys as the scanner writes them, and the name `--job` gives each. */
    const ORDERS_EMAIL_KEY = "modules/Orders/Application/Jobs/SendEmailJob.ts#SendEmailJob";
    const ORDERS_LEGACY_EMAIL_KEY = "modules/Orders/Application/Jobs/Legacy/SendEmailJob.ts#SendEmailJob";
    const ORDERS_INVOICE_KEY = "modules/Orders/Application/Jobs/SendInvoiceJob.ts#SendInvoiceJob";
    const BILLING_EMAIL_KEY = "modules/Billing/Application/Jobs/SendEmailJob.ts#SendEmailJob";
    const SHARED_REPORT_KEY = "shared/Application/Jobs/SendStatusReportJob.ts#SendStatusReportJob";
    const LISTENER_KEY = "modules/Accounts/Application/Listeners/SendWelcomeEmail.ts#SendWelcomeEmail";
    const FRAMEWORK_PRUNE_KEY = "voltis#PruneFinishedJobsJob";
    const BOOTSTRAP_KEY = "bootstrap/Jobs/WarmCacheJob.ts#WarmCacheJob";

    /** A failed job of the class `jobClassKey` names. */
    async function failJobOf(jobClassKey: string, sequence: number, overrides: Partial<QueuedJobEnvelope> = {}): Promise<void>
    {
        await failThroughDriver(
            TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(sequence), job: jobClassKey, ...overrides }),
            JobFailureKind.Failed
        );
    }

    /** The ids in `table`, in id order. */
    async function idsIn(table: "jobs" | "failed"): Promise<readonly unknown[]>
    {
        return (await requireStore().rowsOf(table, "id")).map((row) => row["id"]);
    }

    liveTest("every failed job of the named class goes back as new, on whichever queue it was, keeping its id, while another module's class of the same name and another class of the same module stay failed", async () =>
    {
        await failJobOf(ORDERS_EMAIL_KEY, 1);
        await failJobOf(ORDERS_EMAIL_KEY, 2, { queue: "mail" });
        await failJobOf(BILLING_EMAIL_KEY, 3);
        await failJobOf(ORDERS_INVOICE_KEY, 4);

        expect(await requireHistory().retryJobsNamed("Orders:SendEmailJob", { force: false })).toEqual({
            outcome: "found",
            retried: 2,
            skippedRunOnce: 0,
        });
        expect(await idsIn("failed")).toEqual([TestJobEnvelopes.idAt(3), TestJobEnvelopes.idAt(4)]);

        const waitingRows = await requireStore().rowsOf("jobs", "id");

        expect(waitingRows.map((row) => [row["id"], row["queue"], row["job"], row["attempts"], row["reserved_by"], row["last_error"]])).toEqual([
            [TestJobEnvelopes.idAt(1), "default", ORDERS_EMAIL_KEY, 0, null, null],
            [TestJobEnvelopes.idAt(2), "mail", ORDERS_EMAIL_KEY, 0, null, null],
        ]);
    });

    liveTest("two classes of one name in one module, in different files, share a name, so the failed jobs of both go back", async () =>
    {
        await failJobOf(ORDERS_EMAIL_KEY, 1);
        await failJobOf(ORDERS_LEGACY_EMAIL_KEY, 2);
        await failJobOf(BILLING_EMAIL_KEY, 3);

        expect(await requireHistory().retryJobsNamed("Orders:SendEmailJob", { force: false })).toEqual({
            outcome: "found",
            retried: 2,
            skippedRunOnce: 0,
        });
        expect(await idsIn("jobs")).toEqual([TestJobEnvelopes.idAt(1), TestJobEnvelopes.idAt(2)]);
        expect(await idsIn("failed")).toEqual([TestJobEnvelopes.idAt(3)]);
    });

    liveTest("the class's runOnce jobs stay, counted as skipped, unless forced, and another class's runOnce jobs are never counted", async () =>
    {
        await failJobOf(ORDERS_EMAIL_KEY, 1);
        await failThroughDriver({ ...runOnceEnvelope(2), job: ORDERS_EMAIL_KEY }, JobFailureKind.OutcomeUnknown, { claimsStart: true });
        await failThroughDriver({ ...runOnceEnvelope(3), job: BILLING_EMAIL_KEY }, JobFailureKind.OutcomeUnknown, { claimsStart: true });

        expect(await requireHistory().retryJobsNamed("Orders:SendEmailJob", { force: false })).toEqual({
            outcome: "found",
            retried: 1,
            skippedRunOnce: 1,
        });
        expect(await idsIn("failed")).toEqual([TestJobEnvelopes.idAt(2), TestJobEnvelopes.idAt(3)]);

        // Only the runOnce job is left of the class: found, with nothing to
        // move until it is forced.
        expect(await requireHistory().retryJobsNamed("Orders:SendEmailJob", { force: false })).toEqual({
            outcome: "found",
            retried: 0,
            skippedRunOnce: 1,
        });
        expect(await requireHistory().retryJobsNamed("Orders:SendEmailJob", { force: true })).toEqual({
            outcome: "found",
            retried: 1,
            skippedRunOnce: 0,
        });
        expect(await idsIn("failed")).toEqual([TestJobEnvelopes.idAt(3)]);

        const forcedRow = (await requireStore().rowsOf("jobs", "id")).find((row) => row["id"] === TestJobEnvelopes.idAt(2)) ?? {};

        expect([forcedRow["run_once"], forcedRow["started_at"]]).toEqual([true, null]);
    });

    liveTest.each([
        ["a class under shared/", SHARED_REPORT_KEY, "job", "Shared:SendStatusReportJob"],
        ["a queued listener's class", LISTENER_KEY, "listener", "Accounts:SendWelcomeEmail"],
        ["one of the framework's own jobs", FRAMEWORK_PRUNE_KEY, "framework", "voltis:PruneFinishedJobsJob"],
    ] as const)("%s is named and retried the same way, and the others stay failed", async (_label, jobClassKey, kind, jobName) =>
    {
        await failJobOf(SHARED_REPORT_KEY, 1);
        await failJobOf(LISTENER_KEY, 2, { kind: "listener" });
        await failJobOf(FRAMEWORK_PRUNE_KEY, 3, { kind: "framework", queue: "voltis" });

        expect(await requireHistory().retryJobsNamed(jobName, { force: false })).toEqual({
            outcome: "found",
            retried: 1,
            skippedRunOnce: 0,
        });

        const waitingRows = await requireStore().rowsOf("jobs", "id");

        expect(waitingRows.map((row) => [row["job"], row["kind"]])).toEqual([[jobClassKey, kind]]);
        expect(await requireStore().countOf("failed")).toBe(2);
    });

    liveTest("a name no failed job has retries nothing and changes nothing, and answers every name that has failed jobs in name order, counting keys that share a name together and the jobs no name reaches apart", async () =>
    {
        await failJobOf(ORDERS_INVOICE_KEY, 1);
        await failJobOf(ORDERS_EMAIL_KEY, 2);
        await failJobOf(ORDERS_LEGACY_EMAIL_KEY, 3);
        await failJobOf(ORDERS_EMAIL_KEY, 4);
        await failJobOf(BILLING_EMAIL_KEY, 5);
        await failJobOf(SHARED_REPORT_KEY, 6);
        await failJobOf(FRAMEWORK_PRUNE_KEY, 7, { kind: "framework", queue: "voltis" });
        await failJobOf(BOOTSTRAP_KEY, 8);
        await failJobOf(BOOTSTRAP_KEY, 9);

        expect(await requireHistory().retryJobsNamed("Orders:SendEmialJob", { force: true })).toEqual({
            outcome: "not-found",
            failedJobNames: [
                { name: "Billing:SendEmailJob", failedJobs: 1 },
                { name: "Orders:SendEmailJob", failedJobs: 3 },
                { name: "Orders:SendInvoiceJob", failedJobs: 1 },
                { name: "Shared:SendStatusReportJob", failedJobs: 1 },
                { name: "voltis:PruneFinishedJobsJob", failedJobs: 1 },
            ],
            unnameableJobs: 2,
        });
        expect(await requireStore().countOf("failed")).toBe(9);
        expect(await requireStore().countOf("jobs")).toBe(0);
    });

    liveTest("with no failed job at all, it answers not-found with no names", async () =>
    {
        expect(await requireHistory().retryJobsNamed("Orders:SendEmailJob", { force: false })).toEqual({
            outcome: "not-found",
            failedJobNames: [],
            unnameableJobs: 0,
        });
    });

    // The name is compared with the names read off the keys, never sent to
    // the server as a pattern.
    liveTest.each([
        ["the name in another case", "orders:sendemailjob"],
        ["the start of the class name", "Orders:SendEmail"],
        ["a % where a pattern would match the rest", "Orders:%"],
        ["a _ where a pattern would match one character", "Orders:SendEmailJo_"],
        ["the class name alone", "SendEmailJob"],
        ["the class key itself", ORDERS_EMAIL_KEY],
    ])("a name is matched whole and exactly: %s finds nothing", async (_label, jobName) =>
    {
        await failJobOf(ORDERS_EMAIL_KEY, 1);

        const report = await requireHistory().retryJobsNamed(jobName, { force: true });

        expect(report.outcome).toBe("not-found");
        expect(await requireStore().countOf("failed")).toBe(1);
        expect(await requireStore().countOf("jobs")).toBe(0);
    });

    liveTest("the jobs go back in one statement, so a retry the jobs table refuses leaves every one of them failed", async () =>
    {
        await failJobOf(ORDERS_EMAIL_KEY, 1);
        await failJobOf(ORDERS_EMAIL_KEY, 2);

        // A job already waiting under the second id, as only someone
        // editing the tables could arrange: the INSERT half of the move is
        // refused, and the removal in the same statement with it.
        await requireStore().driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "duplicates" }));

        const connection = requireStore().connection;
        const deleteSpy = spyOn(connection, "delete");
        const withSpy = spyOn(connection, "with");

        try
        {
            const refusal = await FailureCapture.rejection(
                async () => await requireHistory().retryJobsNamed("Orders:SendEmailJob", { force: false }),
                UniqueViolationError
            );

            expect(refusal.constraintName).toBe("jobs_pkey");
            expect([deleteSpy.mock.calls.length, withSpy.mock.calls.length]).toEqual([1, 1]);
        }
        finally
        {
            deleteSpy.mockRestore();
            withSpy.mockRestore();
        }

        expect(await idsIn("failed")).toEqual([TestJobEnvelopes.idAt(1), TestJobEnvelopes.idAt(2)]);
        expect(await requireStore().countOf("jobs")).toBe(1);
    });
});

describe("stats(): what queue:stats shows of each queue", () =>
{
    liveTest("each queue's ready, delayed, running and lapsed jobs are counted, and the oldest ready job's wait leaves out the running job and the lapsed lease that are older", async () =>
    {
        const driver = requireStore().driver;
        const running = TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "mail", availableAt: beforeNow(15 * 60_000) });
        const lapsed = TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "mail", availableAt: beforeNow(20 * 60_000) });

        // Reserved thirty seconds ago with a five-minute lease, so it runs.
        freezeClockAt(beforeNow(30_000));
        await driver.push(running);
        await reserveExactly(running.id, "mail", "voltis-live-worker-running", Duration.ofMinutes(5));

        // Reserved ten minutes ago with a one-minute lease, so it lapsed
        // nine minutes ago, and no worker has reclaimed it.
        freezeClockAt(beforeNow(10 * 60_000));
        await driver.push(lapsed);
        await reserveExactly(lapsed.id, "mail", "voltis-live-worker-lapsed", Duration.ofMinutes(1));

        freezeClockAt(NOW);
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3), queue: "mail", availableAt: beforeNow(5 * 60_000) }));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(4), queue: "mail", availableAt: beforeNow(60_000) }));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(5), queue: "mail", availableAt: NOW.plus(Duration.ofMinutes(10)) }));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(6), queue: "reports", availableAt: NOW }));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(7), queue: "idle", availableAt: NOW.plus(Duration.ofHours(1)) }));

        const snapshot = await requireHistory().stats();

        expect(snapshot.queues).toEqual([
            { queue: "idle", ready: 0, delayed: 1, running: 0, lapsed: 0, oldestReadyWaitMs: null },
            { queue: "mail", ready: 2, delayed: 1, running: 1, lapsed: 1, oldestReadyWaitMs: 5 * 60_000 },
            { queue: "reports", ready: 1, delayed: 0, running: 0, lapsed: 0, oldestReadyWaitMs: 0 },
        ]);
    });

    liveTest("a running job is listed with its worker and how long it has run, and a lapsed lease is listed apart, with the worker that held it", async () =>
    {
        const driver = requireStore().driver;

        freezeClockAt(beforeNow(45_000));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "mail" }));
        await reserveExactly(TestJobEnvelopes.idAt(1), "mail", "voltis-live-worker-running", Duration.ofMinutes(5));
        freezeClockAt(beforeNow(10 * 60_000));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "mail", kind: "listener" }));
        await reserveExactly(TestJobEnvelopes.idAt(2), "mail", "voltis-live-worker-lapsed", Duration.ofMinutes(1));
        freezeClockAt(NOW);

        const snapshot = await requireHistory().stats();

        expect(snapshot.running).toEqual([{
            id: TestJobEnvelopes.idAt(1),
            queue: "mail",
            kind: "job",
            job: TestJobEnvelopes.JOB_KEY,
            attempts: 1,
            workerId: "voltis-live-worker-running",
            heldForMs: 45_000,
        }]);
        expect(snapshot.lapsed).toEqual([{
            id: TestJobEnvelopes.idAt(2),
            queue: "mail",
            kind: "listener",
            job: TestJobEnvelopes.JOB_KEY,
            attempts: 1,
            workerId: "voltis-live-worker-lapsed",
            heldForMs: 10 * 60_000,
        }]);
    });

    liveTest("a lease ending exactly now counts as lapsed, as a reserving worker would reclaim it now, and one ending a millisecond later as running", async () =>
    {
        const driver = requireStore().driver;

        freezeClockAt(beforeNow(60_000));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
        await reserveExactly(TestJobEnvelopes.idAt(1), "default", "voltis-live-worker-ending-now", Duration.ofMinutes(1));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }));
        await reserveExactly(TestJobEnvelopes.idAt(2), "default", "voltis-live-worker-ending-later", Duration.ofMilliseconds(60_001));
        freezeClockAt(NOW);

        const snapshot = await requireHistory().stats();

        expect(snapshot.lapsed.map((held) => held.workerId)).toEqual(["voltis-live-worker-ending-now"]);
        expect(snapshot.running.map((held) => held.workerId)).toEqual(["voltis-live-worker-ending-later"]);
        expect(sizeOf(snapshot.queues, "default")).toMatchObject({ running: 1, lapsed: 1 });
    });

    liveTest("at most 100 held jobs of each kind are listed, the longest held first, while the queue's count still says how many there are", async () =>
    {
        await harness.adminExecute(
            `insert into ${requireStore().qualifiedName("jobs")} (
                id, queue, kind, job, payload, attempts, max_attempts, timeout_ms, backoff, on_lease_lost, run_once,
                available_at, reserved_at, reserved_until, reserved_by, created_at
            )
            select gen_random_uuid(), 'busy', 'job', $1, null, 1, 3, null, '{"kind":"fixed","everyMs":1000}'::jsonb, 'retry', false,
                $2::timestamptz, $2::timestamptz - n * interval '1 second', $2::timestamptz + interval '1 hour',
                'voltis-live-worker-' || n, $2::timestamptz
            from generate_series(1, 101) as n`,
            [TestJobEnvelopes.JOB_KEY, NOW]
        );

        const snapshot = await requireHistory().stats();

        expect(sizeOf(snapshot.queues, "busy").running).toBe(101);
        expect(snapshot.running).toHaveLength(100);
        expect(snapshot.running[0]).toMatchObject({ workerId: "voltis-live-worker-101", heldForMs: 101_000 });
        expect(snapshot.running.some((held) => held.workerId === "voltis-live-worker-1")).toBe(false);
    });

    liveTest("the failed jobs are counted apart from the ones whose outcome is unknown", async () =>
    {
        await failThroughDriver(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }), JobFailureKind.Failed);
        await failThroughDriver(runOnceEnvelope(2), JobFailureKind.OutcomeUnknown, { claimsStart: true });
        await failThroughDriver(runOnceEnvelope(3), JobFailureKind.OutcomeUnknown, { claimsStart: true });

        const snapshot = await requireHistory().stats();

        expect([snapshot.failed, snapshot.outcomeUnknown]).toEqual([1, 2]);
        expect(snapshot.queues).toEqual([]);
    });

    // Rows only someone editing the table could write: a time that is not
    // finite has no wait or hold to work out, and must not fail the
    // statement an operator relies on when something is wrong.
    liveTest("times that are not finite are counted without breaking the snapshot: a ready job at -infinity sets no wait, one at infinity is delayed, and a hold from -infinity reads as none", async () =>
    {
        const driver = requireStore().driver;

        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "odd" }));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "odd" }));
        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(3), queue: "odd" }));
        await harness.adminExecuteRaw(
            `update ${requireStore().qualifiedName("jobs")} set available_at = '-infinity' where id = '${TestJobEnvelopes.idAt(1)}';
            update ${requireStore().qualifiedName("jobs")} set available_at = 'infinity' where id = '${TestJobEnvelopes.idAt(2)}';
            update ${requireStore().qualifiedName("jobs")}
                set reserved_by = 'voltis-live-worker-odd', reserved_at = '-infinity', reserved_until = 'infinity'
                where id = '${TestJobEnvelopes.idAt(3)}';`
        );

        const snapshot = await requireHistory().stats();

        expect(snapshot.queues).toEqual([{ queue: "odd", ready: 1, delayed: 1, running: 1, lapsed: 0, oldestReadyWaitMs: null }]);
        expect(snapshot.running).toMatchObject([{ workerId: "voltis-live-worker-odd", heldForMs: 0 }]);
    });
});

describe("UnservedWork over a live snapshot: a queue no worker is taking jobs from", () =>
{
    const pollIntervalMs = QueueSettings.DEFAULT_POLL_INTERVAL_MS;
    const waitLimitMs = pollIntervalMs + UnservedWork.READY_JOB_WAIT_MARGIN_MS;

    liveTest("a queue whose oldest ready job has waited past the poll interval and the margin is named, one that has waited exactly that long is not", async () =>
    {
        await requireStore().driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "at-the-limit", availableAt: beforeNow(waitLimitMs) }));
        await requireStore().driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "past-the-limit", availableAt: beforeNow(waitLimitMs + 1) }));

        const unserved = UnservedWork.queuesNoWorkerTakesFrom(await requireHistory().stats(), pollIntervalMs);

        expect(unserved.map((queueSize) => queueSize.queue)).toEqual(["past-the-limit"]);
    });

    liveTest("while any job on the connection is running, no queue is named, since a worker is then alive", async () =>
    {
        await requireStore().driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), queue: "past-the-limit", availableAt: beforeNow(10 * waitLimitMs) }));
        await requireStore().driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2), queue: "busy", availableAt: NOW }));
        await reserveExactly(TestJobEnvelopes.idAt(2), "busy");

        expect(UnservedWork.queuesNoWorkerTakesFrom(await requireHistory().stats(), pollIntervalMs)).toEqual([]);
    });
});

describe("scheduledRunRecords(): what is recorded of each schedule entry's last run", () =>
{
    liveTest("an entry no worker has recorded answers none, and a recorded one answers the time its last queued run was due", async () =>
    {
        await recordScheduledRun("task-recorded", NOW);

        const records = await requireHistory().scheduledRunRecords(["task-recorded", "task-never-recorded"]);

        expect([...records.keys()]).toEqual(["task-recorded", "task-never-recorded"]);
        expect(records.get("task-never-recorded")).toEqual({ state: "none" });
        expect(records.get("task-recorded")).toEqual({ state: "recorded", lastRunDueAt: NOW });
    });

    liveTest("a record no date can hold answers unreadable rather than failing the read: either infinity, and a time a millisecond past Instant.LATEST, while Instant.LATEST itself is read", async () =>
    {
        await recordScheduledRun("task-infinity", "infinity");
        await recordScheduledRun("task-minus-infinity", "-infinity");
        await recordScheduledRun("task-past-latest", "275760-09-13 00:00:00.001+00");
        await recordScheduledRun("task-at-latest", Instant.LATEST);

        const records = await requireHistory().scheduledRunRecords(["task-infinity", "task-minus-infinity", "task-past-latest", "task-at-latest"]);

        expect(records.get("task-infinity")).toEqual({ state: "unreadable" });
        expect(records.get("task-minus-infinity")).toEqual({ state: "unreadable" });
        expect(records.get("task-past-latest")).toEqual({ state: "unreadable" });
        expect(records.get("task-at-latest")).toEqual({ state: "recorded", lastRunDueAt: Instant.LATEST });
    });

    liveTest("a time in 4713 BC, near the earliest Postgres stores, is read back as that instant", async () =>
    {
        await recordScheduledRun("task-before-the-common-era", "4713-01-01 00:00:00+00 BC");

        const records = await requireHistory().scheduledRunRecords(["task-before-the-common-era"]);

        expect(records.get("task-before-the-common-era")).toEqual({
            state: "recorded",
            lastRunDueAt: Instant.fromIso("-004712-01-01T00:00:00.000Z"),
        });
    });

    liveTest("only the keys asked about are answered, each once, and no keys asked about answers an empty map", async () =>
    {
        await recordScheduledRun("task-asked", NOW);
        await recordScheduledRun("task-not-asked", NOW);

        const records = await requireHistory().scheduledRunRecords(["task-asked", "task-asked"]);

        expect([...records.keys()]).toEqual(["task-asked"]);
        expect((await requireHistory().scheduledRunRecords([])).size).toBe(0);
    });

    // A task key is a SHA-256 in hex, or one under `voltis:`, but it is
    // bound as one element of a text array, whose literal form quotes
    // these characters and reads a bare NULL as no value at all, so a key
    // holding them must still match its row.
    liveTest("a key holding what a text array's literal form quotes, and a key that is the word NULL, still find their records", async () =>
    {
        const awkwardKey = "voltis:task, \"quoted\" {braced} back\\slash \u{1F4E6}";

        await recordScheduledRun(awkwardKey, NOW);
        await recordScheduledRun("NULL", NOW);

        const records = await requireHistory().scheduledRunRecords([awkwardKey, "NULL"]);

        expect(records.get(awkwardKey)).toEqual({ state: "recorded", lastRunDueAt: NOW });
        expect(records.get("NULL")).toEqual({ state: "recorded", lastRunDueAt: NOW });
    });
});

describe("FinishedJobPruning.overdueByMs(): whether pruning finished jobs has fallen behind", () =>
{
    // Two of the prune job's hourly runs, so one late or failed run is not reported.
    const fallenBehindAfterMs = RETENTION.toMilliseconds() + Duration.ofHours(2).toMilliseconds();

    liveTest("with no finished job kept, pruning is not behind", async () =>
    {
        expect(await FinishedJobPruning.overdueByMs(requireHistory(), queueSettings())).toBeNull();
    });

    liveTest.each([
        ["exactly two hours past the retention", 0, null],
        ["a millisecond more than that", 1, 1],
        ["an hour more than that", 3_600_000, 3_600_000],
    ] as const)("the oldest finished job finished %s answers %p", async (_label, pastTheMarginMs, expectedOverdueMs) =>
    {
        await insertFinishedRowAt(beforeNow(fallenBehindAfterMs + pastTheMarginMs), "oldest");
        await insertFinishedRowAt(NOW, "newest");

        expect(await FinishedJobPruning.overdueByMs(requireHistory(), queueSettings())).toBe(expectedOverdueMs);
    });

    liveTest("the margin is counted from the configured retention: the same row is not behind under a retention a day longer", async () =>
    {
        await insertFinishedRowAt(beforeNow(fallenBehindAfterMs + 1), "oldest");

        const longerRetention = QueueSettings.fromConfig(
            { ...QUEUE_CONFIG, finishedJobs: { enabled: true, retention: RETENTION.plus(Duration.ofDays(1)) } },
            false,
            null
        );

        expect(await FinishedJobPruning.overdueByMs(requireHistory(), queueSettings())).toBe(1);
        expect(await FinishedJobPruning.overdueByMs(requireHistory(), longerRetention)).toBeNull();
    });

    liveTest("a finish time that is not finite is passed over, so a -infinity row neither hides the oldest real one nor reads as overdue by itself", async () =>
    {
        await insertFinishedRowAt("-infinity", "minus infinity");
        await insertFinishedRowAt("infinity", "infinity");

        expect(await FinishedJobPruning.overdueByMs(requireHistory(), queueSettings())).toBeNull();

        await insertFinishedRowAt(beforeNow(fallenBehindAfterMs + 500), "oldest real one");

        expect(await FinishedJobPruning.overdueByMs(requireHistory(), queueSettings())).toBe(500);
    });

    liveTest("a finish time ahead of the clock, as a clock set back would leave, is not overdue", async () =>
    {
        await insertFinishedRowAt(NOW.plus(Duration.ofDays(3)), "ahead of the clock");

        expect(await FinishedJobPruning.overdueByMs(requireHistory(), queueSettings())).toBeNull();
    });
});

describe("prune(before, shouldStop): removing finished jobs older than the retention", () =>
{
    liveTest("only jobs finished strictly before the cut-off are removed: one finished at the cut-off and one after it are kept", async () =>
    {
        await insertFinishedRows(10, beforeNow(60_000));
        await insertFinishedRowAt(NOW, "at the cut-off");
        await insertFinishedRowAt(NOW.plus(Duration.ofMinutes(1)), "after the cut-off");

        expect(await requireHistory().prune(NOW, () => false)).toBe(10);

        const keptLabels = await harness.adminExecute(
            `select payload->>'label' as label from ${requireStore().qualifiedName("finished")} order by finished_at`
        );

        expect(keptLabels.rows.map((row) => row["label"])).toEqual(["at the cut-off", "after the cut-off"]);
    });

    // The delete statements are counted at the connection: each chunk is a
    // statement of its own, and the stop is asked only after a full chunk.
    liveTest.each([
        ["one fewer than a chunk is removed in one statement, the stop never asked", DatabaseJobHistory.PRUNE_BATCH_SIZE - 1, 1, 0],
        ["exactly one chunk takes a second, empty statement to see the backlog is gone", DatabaseJobHistory.PRUNE_BATCH_SIZE, 2, 1],
        ["more than two chunks are removed in chunks until a short one", 2 * DatabaseJobHistory.PRUNE_BATCH_SIZE + 2_000, 3, 2],
    ] as const)("%s", async (_label, dueCount, expectedStatements, expectedStopQuestions) =>
    {
        const connection = requireStore().connection;
        let stopQuestions = 0;

        await insertFinishedRows(dueCount, beforeNow(60_000));

        const deleteSpy = spyOn(connection, "delete");

        try
        {
            const prunedCount = await requireHistory().prune(NOW, () =>
            {
                stopQuestions += 1;

                return false;
            });

            expect(prunedCount).toBe(dueCount);
            expect([deleteSpy.mock.calls.length, stopQuestions]).toEqual([expectedStatements, expectedStopQuestions]);
        }
        finally
        {
            deleteSpy.mockRestore();
        }

        expect(await requireStore().countOf("finished")).toBe(0);
    }, 60_000);

    liveTest("a stop asked for after the first chunk ends the prune there, having removed the oldest jobs first, and the next prune finishes the backlog", async () =>
    {
        const dueCount = 2 * DatabaseJobHistory.PRUNE_BATCH_SIZE + 2_000;

        await insertFinishedRows(dueCount, beforeNow(60_000));

        expect(await requireHistory().prune(NOW, () => true)).toBe(DatabaseJobHistory.PRUNE_BATCH_SIZE);

        // Job n finished n milliseconds before the newest, so the chunk
        // removed must have been the highest numbers.
        expect(await finishedNumbersLeft()).toEqual({
            count: dueCount - DatabaseJobHistory.PRUNE_BATCH_SIZE,
            lowest: 1,
            highest: dueCount - DatabaseJobHistory.PRUNE_BATCH_SIZE,
        });
        expect(await requireHistory().prune(NOW, () => false)).toBe(dueCount - DatabaseJobHistory.PRUNE_BATCH_SIZE);
        expect(await finishedNumbersLeft()).toEqual({ count: 0, lowest: null, highest: null });
    }, 60_000);

    liveTest("the stop is asked only between chunks, so a prune with fewer due than a chunk removes them all even when asked to stop", async () =>
    {
        await insertFinishedRows(3, beforeNow(60_000));

        expect(await requireHistory().prune(NOW, () => true)).toBe(3);
        expect(await requireStore().countOf("finished")).toBe(0);
    });

    liveTest("a finish time of -infinity is older than any cut-off, so it is removed, and one of infinity is never due", async () =>
    {
        await insertFinishedRowAt("-infinity", "minus infinity");
        await insertFinishedRowAt("infinity", "infinity");

        expect(await requireHistory().prune(NOW, () => false)).toBe(1);

        const kept = await harness.adminExecute(`select payload->>'label' as label from ${requireStore().qualifiedName("finished")}`);

        expect(kept.rows.map((row) => row["label"])).toEqual(["infinity"]);
    });
});
