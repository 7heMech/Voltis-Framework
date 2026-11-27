import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { DatabaseQueueDriver } from "@voltis/modules/Queue/Drivers/Database/DatabaseQueueDriver";
import { JobFailureKind } from "@voltis/modules/Queue/Enums/JobFailureKind";
import { QueueTablesMissingError } from "@voltis/modules/Queue/Errors/QueueTablesMissingError";
import { FailureText } from "@voltis/modules/Queue/Internal/FailureText";
import type { JobFailureRecord } from "@voltis/modules/Queue/Types/JobSettlement";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { JobReservation } from "@voltis/modules/Queue/Types/JobReservation";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveQueueStore } from "@voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * What the database driver's settling verbs leave in the tables, read
 * back through the harness's own connection rather than through the
 * driver. The driver contract (run against this driver in its own live
 * file) proves what each verb answers; this file proves what each one
 * stores:
 *
 * - **Fencing.** Every change a worker makes to a job names the job and
 *   the worker together, so a worker whose lease lapsed, or that never
 *   held the job, changes no column of the row and moves nothing.
 * - **Moves.** `finish()` and `fail()` are one statement each: the row
 *   leaves `jobs` and lands in its history table with every field it
 *   held, or, when the move fails, the row stays in `jobs` as it was.
 *   With finished jobs off, `finish()` deletes the row instead.
 * - **Failure text.** An error's class, message and stack, and a
 *   release's last error, are made storable first: a job must never stay
 *   reserved because its failure could not be written.
 * - **A missing table** is the queue's own error, naming the command that
 *   creates it, never a bare server error.
 *
 * Every case freezes the framework clock, which the driver reads
 * whenever it stamps a time, so the stored times are exact.
 *
 * Runs only under the open gate (`bun run test:queue:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_fencing_moves" });

const START: Instant = Instant.fromIso("2026-11-10T12:00:00.000Z");

const LEASE: Duration = Duration.ofSeconds(60);

const WORKER: string = "fencing-host:4242:0197a1b2c3d4";

const FAILURE: JobFailureRecord = {
    kind: JobFailureKind.Failed,
    errorClass: "LedgerUnavailableError",
    errorMessage: "The ledger refused the connection.",
    errorStack: "LedgerUnavailableError: The ledger refused the connection.\n    at sync (ledger.ts:10:5)",
    countAttempt: true,
};

/** The columns every one of the three job tables holds, in the order the moves list them. */
const JOB_COLUMNS: readonly string[] = [
    "id", "queue", "kind", "job", "payload", "attempts", "max_attempts", "timeout_ms", "backoff", "on_lease_lost",
    "run_once", "available_at", "reserved_at", "reserved_until", "reserved_by", "started_at", "wait_ms", "last_error",
    "created_at",
];

type StoredRow = Readonly<Record<string, unknown>>;

type StoredTables = {
    readonly jobs: readonly StoredRow[];
    readonly failed: readonly StoredRow[];
    readonly finished: readonly StoredRow[];
};

let store: LiveQueueStore | null = null;

function openStore(): LiveQueueStore
{
    if (store === null)
    {
        throw new Error("The live queue store was not opened: the gate is closed or beforeAll failed.");
    }

    return store;
}

function freezeClockAt(instant: Instant): void
{
    Clock.bind(new FrozenClock(instant));
}

/** Every row of the three job tables, as the server holds them. */
async function storedTables(): Promise<StoredTables>
{
    return {
        jobs: await openStore().rowsOf("jobs", "id"),
        failed: await openStore().rowsOf("failed", "id"),
        finished: await openStore().rowsOf("finished", "id"),
    };
}

/** The one row a table holds, failing when it holds any other number. */
async function onlyRowOf(table: "jobs" | "failed" | "finished"): Promise<StoredRow>
{
    const rows = await openStore().rowsOf(table, "id");

    if (rows.length !== 1)
    {
        throw new Error(`Expected exactly one row in the ${table} table, but it holds ${rows.length}.`);
    }

    return rows[0] as StoredRow;
}

/** The job columns of a history row, without the columns its own table adds. */
function jobFieldsOf(historyRow: StoredRow): StoredRow
{
    return Object.fromEntries(JOB_COLUMNS.map((columnName) => [columnName, historyRow[columnName]]));
}

/** Pushes one job at the frozen time and reserves it for `WORKER` through `driver`. */
async function reservedJob(
    driver: DatabaseQueueDriver,
    overrides: Partial<QueuedJobEnvelope> = {}
): Promise<JobReservation>
{
    await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1), ...overrides }));

    return TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, WORKER, LEASE));
}

/**
 * A job whose stored fields all differ from one another wherever two
 * columns share a type, so a move that listed two columns in the wrong
 * order would land a value in the wrong column. By the time it is
 * returned it has been reserved, released with an error, reserved again
 * and has claimed its start, so every nullable column holds a value.
 */
async function jobWithEveryFieldSet(): Promise<JobReservation>
{
    const driver = openStore().driver;

    freezeClockAt(START);
    await driver.push(TestJobEnvelopes.of({
        id: TestJobEnvelopes.idAt(7),
        queue: "ledger",
        payload: { ledgerId: "led-77", amounts: [12.5, -3, 0], note: "caf\u00E9 \u{1F642}" },
        maxAttempts: 5,
        timeoutMs: 30_000,
        backoff: { kind: "exponential", fromMs: 2_000, upToMs: 64_000 },
        onLeaseLost: LeaseLost.Fail,
        runOnce: true,
        availableAt: START.plus(Duration.ofSeconds(1)),
        createdAt: START,
    }));

    freezeClockAt(START.plus(Duration.ofSeconds(2)));
    const first = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, WORKER, LEASE));

    await driver.release(first.lease, {
        availableAt: START.plus(Duration.ofSeconds(3)),
        lastError: "The first attempt timed out.",
        countAttempt: true,
    });

    freezeClockAt(START.plus(Duration.ofSeconds(4)));
    const second = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, WORKER, LEASE));

    freezeClockAt(START.plus(Duration.ofSeconds(5)));
    expect(await driver.claimStart(second.lease)).toBe("claimed");

    freezeClockAt(START.plus(Duration.ofSeconds(6)));

    return second;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-fencing-moves" });
});

afterAll(async () =>
{
    await store?.close();
    await harness.stop();
});

beforeEach(async () =>
{
    if (store === null)
    {
        return;
    }

    await store.empty();
    freezeClockAt(START);
});

afterEach(() =>
{
    resetBoundClock();
});

describe("fencing: a lease that does not hold the job changes nothing stored", () =>
{
    const strangers: readonly (readonly [string, (lease: JobLease) => JobLease])[] = [
        ["another worker's id", (lease) => ({ jobId: lease.jobId, workerId: "another-host:1:0197ffffffff" })],
        ["the worker's id in another case", (lease) => ({ jobId: lease.jobId, workerId: lease.workerId.toUpperCase() })],
        ["a prefix of the worker's id", (lease) => ({ jobId: lease.jobId, workerId: lease.workerId.slice(0, -1) })],
        ["the worker's id with a trailing space", (lease) => ({ jobId: lease.jobId, workerId: `${lease.workerId} ` })],
        ["an empty worker id", (lease) => ({ jobId: lease.jobId, workerId: "" })],
        ["the worker's own id with a job id no row holds", (lease) => ({ jobId: TestJobEnvelopes.idAt(99), workerId: lease.workerId })],
    ];

    liveTest.each(strangers)("every settling verb through %s answers lease-lost, and no column of any table changes", async (_, strangerOf) =>
    {
        const reservation = await reservedJob(openStore().driver, { runOnce: true });
        const stranger = strangerOf(reservation.lease);
        const before = await storedTables();
        const driver = openStore().driver;

        freezeClockAt(START.plus(Duration.ofSeconds(30)));

        expect(await driver.renewLease(stranger, LEASE)).toBe("lease-lost");
        expect(await driver.claimStart(stranger)).toBe("lease-lost");
        expect(await driver.finish(stranger, { durationMs: 40 })).toBe("lease-lost");
        expect(await driver.release(stranger, { availableAt: START, lastError: "stolen", countAttempt: false })).toBe("lease-lost");
        expect(await driver.fail(stranger, FAILURE)).toBe("lease-lost");
        expect(await driver.drop(stranger)).toBe("lease-lost");

        // The row is still the reservation's own: the lease expiry the
        // reservation set, no start, the attempt still counted, and
        // nothing in either history table.
        expect(await storedTables()).toEqual(before);
        expect(before.jobs[0]?.["reserved_by"]).toBe(WORKER);
        expect(before.failed).toEqual([]);
        expect(before.finished).toEqual([]);
    });

    liveTest("with finished jobs off, a stranger's finish() still answers lease-lost and the row stays in jobs", async () =>
    {
        const driverWithoutFinishedJobs = openStore().anotherDriver({ keepsFinishedJobs: false });
        const reservation = await reservedJob(driverWithoutFinishedJobs);
        const before = await storedTables();

        expect(await driverWithoutFinishedJobs.finish({ jobId: reservation.lease.jobId, workerId: "another-worker" }, { durationMs: 1 }))
            .toBe("lease-lost");
        expect(await storedTables()).toEqual(before);
        expect(before.jobs).toHaveLength(1);
    });

    liveTest("once a worker has released its job, its lease changes nothing: the row is reserved by no one", async () =>
    {
        const reservation = await reservedJob(openStore().driver);
        const driver = openStore().driver;

        expect(await driver.release(reservation.lease, { availableAt: START, lastError: null, countAttempt: true })).toBe("settled");

        const released = await storedTables();

        expect(released.jobs[0]?.["reserved_by"]).toBe(null);
        expect(await driver.renewLease(reservation.lease, LEASE)).toBe("lease-lost");
        expect(await driver.finish(reservation.lease, { durationMs: 1 })).toBe("lease-lost");
        expect(await driver.fail(reservation.lease, FAILURE)).toBe("lease-lost");
        expect(await driver.release(reservation.lease, { availableAt: START, lastError: null, countAttempt: false })).toBe("lease-lost");
        expect(await driver.drop(reservation.lease)).toBe("lease-lost");
        expect(await storedTables()).toEqual(released);
    });
});

describe("the holder's own changes to the row it holds", () =>
{
    liveTest("renewLease() moves reserved_until to the time plus the duration and changes no other column", async () =>
    {
        const reservation = await reservedJob(openStore().driver);
        const before = await onlyRowOf("jobs");

        freezeClockAt(START.plus(Duration.ofSeconds(20)));
        expect(await openStore().driver.renewLease(reservation.lease, Duration.ofSeconds(90))).toBe("settled");

        const after = await onlyRowOf("jobs");

        expect(after["reserved_until"]).toEqual(START.plus(Duration.ofSeconds(110)));
        expect({ ...after, reserved_until: null }).toEqual({ ...before, reserved_until: null });
    });

    liveTest("claimStart() records the time it was claimed once: a second claim answers lease-lost and keeps the first time", async () =>
    {
        const reservation = await reservedJob(openStore().driver, { runOnce: true });

        freezeClockAt(START.plus(Duration.ofSeconds(5)));
        expect(await openStore().driver.claimStart(reservation.lease)).toBe("claimed");

        freezeClockAt(START.plus(Duration.ofSeconds(9)));
        expect(await openStore().driver.claimStart(reservation.lease)).toBe("lease-lost");

        expect((await onlyRowOf("jobs"))["started_at"]).toEqual(START.plus(Duration.ofSeconds(5)));
    });

    liveTest("release() clears the reservation, sets the new available time and the error, and keeps the attempt counted", async () =>
    {
        const reservation = await reservedJob(openStore().driver);
        const before = await onlyRowOf("jobs");

        expect(await openStore().driver.release(reservation.lease, {
            availableAt: START.plus(Duration.ofMinutes(5)),
            lastError: "The ledger was busy.",
            countAttempt: true,
        })).toBe("settled");

        const after = await onlyRowOf("jobs");

        expect(after["reserved_at"]).toBe(null);
        expect(after["reserved_until"]).toBe(null);
        expect(after["reserved_by"]).toBe(null);
        expect(after["available_at"]).toEqual(START.plus(Duration.ofMinutes(5)));
        expect(after["last_error"]).toBe("The ledger was busy.");
        expect(after["attempts"]).toBe(1);
        expect(after["wait_ms"]).toBe(before["wait_ms"]);
        expect(after["created_at"]).toEqual(before["created_at"]);
    });

    liveTest("release() with countAttempt false gives the attempt back in the stored count, as a drain does for a job it stopped", async () =>
    {
        const reservation = await reservedJob(openStore().driver, { maxAttempts: 1 });

        expect((await onlyRowOf("jobs"))["attempts"]).toBe(1);
        expect(await openStore().driver.release(reservation.lease, { availableAt: START, lastError: null, countAttempt: false }))
            .toBe("settled");
        expect((await onlyRowOf("jobs"))["attempts"]).toBe(0);
    });

    liveTest("release() with no error stores SQL NULL, clearing an earlier attempt's error", async () =>
    {
        const driver = openStore().driver;
        const first = await reservedJob(driver);

        await driver.release(first.lease, { availableAt: START, lastError: "The first attempt failed.", countAttempt: true });

        const second = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, WORKER, LEASE));

        expect(second.lastError).toBe("The first attempt failed.");
        await driver.release(second.lease, { availableAt: START, lastError: null, countAttempt: false });

        expect((await onlyRowOf("jobs"))["last_error"]).toBe(null);
    });
});

describe("finish(): the row moves to finished_jobs whole, or is deleted when finished jobs are off", () =>
{
    liveTest("the row leaves jobs and lands in finished_jobs with every field it held, its duration and the time it finished", async () =>
    {
        const reservation = await jobWithEveryFieldSet();
        const held = await onlyRowOf("jobs");

        // Every column holds a value, so a move that dropped one would show.
        expect(JOB_COLUMNS.filter((columnName) => held[columnName] === null)).toEqual([]);
        expect(await openStore().driver.finish(reservation.lease, { durationMs: 1_234 })).toBe("settled");

        const finished = await onlyRowOf("finished");

        expect(await openStore().countOf("jobs")).toBe(0);
        expect(await openStore().countOf("failed")).toBe(0);
        expect(jobFieldsOf(finished)).toEqual(jobFieldsOf(held));
        expect(finished["duration_ms"]).toBe("1234");
        expect(finished["finished_at"]).toEqual(START.plus(Duration.ofSeconds(6)));
    });

    liveTest.each([
        ["no time at all", 0, "0"],
        ["the largest safe integer", Number.MAX_SAFE_INTEGER, "9007199254740991"],
    ])("a duration of %s is stored exactly", async (_, durationMs, storedText) =>
    {
        const reservation = await reservedJob(openStore().driver);

        expect(await openStore().driver.finish(reservation.lease, { durationMs: durationMs })).toBe("settled");
        expect((await onlyRowOf("finished"))["duration_ms"]).toBe(storedText);
    });

    liveTest("with finished jobs off, the row is deleted and nothing is written to finished_jobs", async () =>
    {
        const driverWithoutFinishedJobs = openStore().anotherDriver({ keepsFinishedJobs: false });
        const reservation = await reservedJob(driverWithoutFinishedJobs);

        expect(await driverWithoutFinishedJobs.finish(reservation.lease, { durationMs: 12 })).toBe("settled");
        expect(await storedTables()).toEqual({ jobs: [], failed: [], finished: [] });
    });

    liveTest("drop() deletes the row and records it in neither history table", async () =>
    {
        const reservation = await reservedJob(openStore().driver);

        expect(await openStore().driver.drop(reservation.lease)).toBe("settled");
        expect(await storedTables()).toEqual({ jobs: [], failed: [], finished: [] });
    });
});

describe("fail(): the row moves to failed_jobs whole, with how it failed", () =>
{
    liveTest("the row leaves jobs and lands in failed_jobs with every field it held, the failure's kind, class, message and stack, and the time it failed", async () =>
    {
        const reservation = await jobWithEveryFieldSet();
        const held = await onlyRowOf("jobs");

        expect(await openStore().driver.fail(reservation.lease, FAILURE)).toBe("settled");

        const failed = await onlyRowOf("failed");

        expect(await openStore().countOf("jobs")).toBe(0);
        expect(await openStore().countOf("finished")).toBe(0);
        expect(jobFieldsOf(failed)).toEqual(jobFieldsOf(held));
        expect({
            failureKind: failed["failure_kind"],
            errorClass: failed["error_class"],
            errorMessage: failed["error_message"],
            errorStack: failed["error_stack"],
        }).toEqual({
            failureKind: "failed",
            errorClass: FAILURE.errorClass,
            errorMessage: FAILURE.errorMessage,
            errorStack: FAILURE.errorStack,
        });
        expect(failed["failed_at"]).toEqual(START.plus(Duration.ofSeconds(6)));
    });

    // A worker that reserves a job only to find an earlier worker was lost
    // running it never runs the job, so its reservation is no attempt.
    liveTest("a failure with countAttempt false records one fewer attempt than the reservation counted, every other field moved as it was", async () =>
    {
        const reservation = await jobWithEveryFieldSet();
        const held = await onlyRowOf("jobs");

        expect(await openStore().driver.fail(reservation.lease, { ...FAILURE, countAttempt: false })).toBe("settled");

        const failed = await onlyRowOf("failed");

        expect(failed["attempts"]).toBe(Number(held["attempts"]) - 1);
        expect(jobFieldsOf({ ...failed, attempts: held["attempts"] })).toEqual(jobFieldsOf(held));
    });

    liveTest.each(Object.values(JobFailureKind))("a failure of kind %s is recorded as that failure_kind, which queue:failed --unknown filters by", async (failureKind) =>
    {
        const reservation = await reservedJob(openStore().driver);

        await openStore().driver.fail(reservation.lease, { ...FAILURE, kind: failureKind });

        expect((await onlyRowOf("failed"))["failure_kind"]).toBe(failureKind);
    });

    liveTest("a failure with no stack stores SQL NULL, not the text 'null'", async () =>
    {
        const reservation = await reservedJob(openStore().driver);

        await openStore().driver.fail(reservation.lease, { ...FAILURE, errorStack: null });

        expect((await onlyRowOf("failed"))["error_stack"]).toBe(null);
    });
});

describe("failure text Postgres would refuse is stored made safe, so the job never stays stuck", () =>
{
    const LONG_TEXT_PREFIX = "x".repeat(FailureText.MAXIMUM_BYTES - Buffer.byteLength(" \u2026 (truncated)", "utf8") - 1);

    const hazards: readonly (readonly [string, string, string])[] = [
        // The server refuses a NUL in text outright (SQLSTATE 22021).
        ["a NUL", "Disk\x00Error", "DiskError"],
        // The client's UTF-8 encoder writes a lone surrogate as U+FFFD,
        // so it reaches the server as the replacement character.
        ["a lone surrogate", "Bad\uD800Thing", "Bad\uFFFDThing"],
        // Past the byte budget, cut before the emoji that would not fit whole.
        ["text past the byte budget", `${LONG_TEXT_PREFIX}\u{1F642}${"y".repeat(100)}`, `${LONG_TEXT_PREFIX} \u2026 (truncated)`],
    ];

    liveTest.each(hazards)("%s in the error's class, message and stack is stored made safe by fail()", async (_, hazardousText, storedText) =>
    {
        const reservation = await reservedJob(openStore().driver);

        expect(await openStore().driver.fail(reservation.lease, {
            kind: JobFailureKind.Failed,
            errorClass: hazardousText,
            errorMessage: hazardousText,
            errorStack: hazardousText,
            countAttempt: true,
        })).toBe("settled");

        const failed = await onlyRowOf("failed");

        expect(failed["error_class"]).toBe(storedText);
        expect(failed["error_message"]).toBe(storedText);
        expect(failed["error_stack"]).toBe(storedText);
        expect(Buffer.byteLength(String(failed["error_message"]), "utf8")).toBeLessThanOrEqual(FailureText.MAXIMUM_BYTES);
    }, 15_000);

    liveTest.each(hazards)("%s in a release's error is stored made safe, and the job goes back to wait", async (_, hazardousText, storedText) =>
    {
        const reservation = await reservedJob(openStore().driver);

        expect(await openStore().driver.release(reservation.lease, { availableAt: START, lastError: hazardousText, countAttempt: true }))
            .toBe("settled");

        const released = await onlyRowOf("jobs");

        expect(released["last_error"]).toBe(storedText);
        expect(released["reserved_by"]).toBe(null);
    }, 15_000);
});

describe("a missing table is the queue's own error, naming the command that creates it", () =>
{
    const MISSING_TABLE_NAMES = {
        jobs: "fm_missing_jobs",
        failed: "fm_missing_failed",
        finished: "fm_missing_finished",
        schedules: "fm_missing_schedules",
    } as const;

    let missingTableStore: LiveQueueStore | null = null;

    async function missingStore(): Promise<LiveQueueStore>
    {
        missingTableStore ??= await LiveQueueStore.open(harness, {
            applicationName: "voltis-live-queue-fencing-missing",
            queueConnectionName: "reports",
            tableNames: MISSING_TABLE_NAMES,
        });

        return missingTableStore;
    }

    async function dropTable(tableName: string): Promise<void>
    {
        await harness.adminExecuteRaw(`drop table if exists "${harness.schemaName}"."${tableName}"`);
    }

    async function reinstall(): Promise<void>
    {
        await (await missingStore()).installer.install();
        await (await missingStore()).empty();
    }

    function expectMissingTables(failure: QueueTablesMissingError): void
    {
        expect(failure.code).toBe("queue-tables-missing");
        expect(failure.connectionName).toBe("reports");
        expect(failure.tableNames).toEqual(Object.values(MISSING_TABLE_NAMES));
        expect(failure.message).toContain("Create them with 'queue:install-tables --connection=reports'");
        expect(failure.cause).toBeInstanceOf(QueryExecutionError);
        expect((failure.cause as QueryExecutionError).sqlState).toBe("42P01");
    }

    afterAll(async () =>
    {
        await missingTableStore?.close();
    });

    liveTest("a push with the jobs table dropped raises QueueTablesMissingError naming the connection and its tables, the server's error its cause", async () =>
    {
        const missingTables = await missingStore();

        await dropTable(MISSING_TABLE_NAMES.jobs);

        try
        {
            const failure = await FailureCapture.rejection(
                async () => await missingTables.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) })),
                QueueTablesMissingError
            );

            expectMissingTables(failure);
        }
        finally
        {
            await reinstall();
        }
    });

    liveTest("every settling verb, and a reservation, with the jobs table dropped raises the same error", async () =>
    {
        const missingTables = await missingStore();
        const lease: JobLease = { jobId: TestJobEnvelopes.idAt(1), workerId: WORKER };
        const driver = missingTables.driver;

        await dropTable(MISSING_TABLE_NAMES.jobs);

        try
        {
            const verbs: readonly (readonly [string, () => Promise<unknown>])[] = [
                ["reserve", async () => await driver.reserve({ kind: "every-queue" }, WORKER, LEASE)],
                ["claimStart", async () => await driver.claimStart(lease)],
                ["renewLease", async () => await driver.renewLease(lease, LEASE)],
                ["finish", async () => await driver.finish(lease, { durationMs: 1 })],
                ["release", async () => await driver.release(lease, { availableAt: START, lastError: null, countAttempt: true })],
                ["fail", async () => await driver.fail(lease, FAILURE)],
                ["drop", async () => await driver.drop(lease)],
            ];

            for (const [verbName, runVerb] of verbs)
            {
                const failure = await FailureCapture.rejection(runVerb, QueueTablesMissingError);

                expect({ verb: verbName, code: failure.code }).toEqual({ verb: verbName, code: "queue-tables-missing" });
                expectMissingTables(failure);
            }
        }
        finally
        {
            await reinstall();
        }
    });

    liveTest("finish() with only finished_jobs dropped raises the error too, and the job stays in jobs, still reserved", async () =>
    {
        const missingTables = await missingStore();
        const reservation = await reservedJob(missingTables.driver);

        await dropTable(MISSING_TABLE_NAMES.finished);

        try
        {
            const failure = await FailureCapture.rejection(
                async () => await missingTables.driver.finish(reservation.lease, { durationMs: 1 }),
                QueueTablesMissingError
            );

            expectMissingTables(failure);

            const stillHeld = await harness.adminExecute(
                `select reserved_by from "${harness.schemaName}"."${MISSING_TABLE_NAMES.jobs}" where id = $1`,
                [reservation.lease.jobId]
            );

            expect(stillHeld.rows).toEqual([{ reserved_by: WORKER }]);
        }
        finally
        {
            await reinstall();
        }
    });

    liveTest("any other server error is passed on as itself: a second push of the same id is a unique violation, not a missing table", async () =>
    {
        const driver = openStore().driver;

        await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

        const failure = await FailureCapture.rejection(
            async () => await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) })),
            UniqueViolationError
        );

        expect(failure.sqlState).toBe("23505");
        expect(await openStore().countOf("jobs")).toBe(1);
    });
});
