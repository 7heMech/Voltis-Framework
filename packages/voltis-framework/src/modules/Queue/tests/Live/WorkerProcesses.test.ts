import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import type { DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import { SslMode } from "@voltis/modules/Database/Types/SslMode";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { waitForValue, waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { SubprocessSignal } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { ProbeNote, WorkerLogLine } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * Real `queue:work` processes on real Postgres, for what only a separate
 * process can show: a worker killed mid-job and the worker that reclaims its
 * job, a lease handed to another worker while a job blocks its thread,
 * real SIGTERM and SIGINT deliveries, an uncaught exception in a job's
 * code, and the lease thread's own connection over TLS. Each worker is spawned from an app composed over the queue's
 * live fixture, with a three-second lease (renewed every second) and the
 * fixture's probe jobs, which note what they did in a file the case names.
 * A case synchronises on those notes, the queue's rows and the worker's log
 * lines.
 *
 * The prune of finished jobs is turned off in every composed app (see
 * `queue-finished-jobs-off.ts`), so a worker never queues the framework's
 * hourly prune beside the job a case queued.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_worker_processes" });

/** The name the composed apps' connections show in `pg_stat_activity`. */
const APPLICATION_NAME: string = "voltis-live-worker-processes";

/** The committed queue configs the cases compose over `queue-live-app`. */
const OVERRIDES: LiveAppBase = {
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    fixtureName: "queue-live-worker-processes",
};

/** The fixture's queue settings, with finished jobs not kept: `worker.drainTimeout` is 1.5 seconds. */
const QUEUE_CONFIG: string = "config/queue-finished-jobs-off.ts";

/** As {@link QUEUE_CONFIG}, with a drain of 10 seconds. */
const LONG_DRAIN_QUEUE_CONFIG: string = "config/queue-finished-jobs-off-long-drain.ts";

/** `worker.drainTimeout` in {@link QUEUE_CONFIG}. */
const DRAIN_TIMEOUT_MS: number = 1_500;

/** `worker.drainTimeout` in {@link LONG_DRAIN_QUEUE_CONFIG}. */
const LONG_DRAIN_TIMEOUT_MS: number = 10_000;

/**
 * How long after one SIGTERM or SIGINT another counts as a delivery of the
 * same press, as `Application.onTerminationRequest()` counts them.
 */
const DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS: number = 500;

/**
 * How far a note's time may read before a time this process took earlier.
 * Both come from the system clock, read in whole milliseconds, so a note
 * can read a millisecond short; the margin also covers a timer that fires a
 * little before its delay.
 */
const CLOCK_READING_TOLERANCE_MS: number = 25;

/** The worker id the lost-lease case hands a job to, as another worker would reserve it. */
const OTHER_WORKER_ID: string = "another-host:4242:000000000000";

/** The queue's four tables in the test file's schema, emptied before every case. */
const QUEUE_TABLE_NAMES: readonly string[] = ["jobs", "failed_jobs", "finished_jobs", "job_schedules"];

/** Phrases only one log line of the worker writes, each pinning the path that wrote it. */
const LOG_PHRASES = {
    hookSkippedAfterLostLease: "was about to be failed, but its lease had been lost",
    failureRecorded: "failed and will not be retried",
    stoppedByLostLease: "was stopped: its lease had lapsed or another worker holds it",
    reclaimed: "whose lease on it lapsed before the job settled, usually because that worker crashed or was killed.",
    stoppedByDrain: "was stopped by the worker's drain. It goes back on its queue, and this attempt does not count against its attempts.",
    stopping: "The queue worker is stopping: it takes no more jobs, and lets the running job finish.",
    stoppingAfterFatalFailure: "The queue worker is stopping after a fatal failure in its process",
    leftForItsLeaseAfterFatalFailure: "was stopped by the worker's drain after a fatal failure in the worker's process. Nothing is recorded for it",
    stoppingNow: "The queue worker is stopping now: the running job is stopped without waiting.",
    workerStopped: "The queue worker stopped: ",
} as const;

/** An app booted in this process from a composed root, to install the tables and queue jobs. */
type BootedApp = {
    readonly composedRoot: string;
    readonly queues: QueueManager;
};

let noteDirectory: string | undefined;
let noteFileCount: number = 0;

/**
 * Composes the queue's live fixture with `queueConfigFile` as its
 * `config/queue.ts` and one database connection on the harness's
 * coordinates, boots it in this process, installs the queue's tables in the
 * test file's schema and empties them, so every case starts from no jobs
 * and no records.
 */
async function bootApp(
    queueConfigFile: string,
    connectionOverrides: Partial<DatabaseConnectionConfig> = {}
): Promise<BootedApp>
{
    const composedRoot = await LiveApp.composeFrom(QueueLiveApp.BASE, {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: harness.connectionConfigEntry({ applicationName: APPLICATION_NAME, ...connectionOverrides }),
        },
    }, {
        "config/queue.ts": { copyFrom: LiveApp.overridePath(queueConfigFile, OVERRIDES) },
    });
    const application = await LiveApp.boot(composedRoot);
    const queues = await application.container.resolve(QueueManager);

    await (await queues.tableInstallerFor("database")).install();
    await harness.adminExecuteRaw(`truncate ${QUEUE_TABLE_NAMES.map((tableName) => harness.qualifiedName(tableName)).join(", ")}`);

    return { composedRoot: composedRoot, queues: queues };
}

/** Queues the probe job `jobName` on the database connection. */
async function pushJob(app: BootedApp, jobName: string, payload: Readonly<Record<string, unknown>>): Promise<void>
{
    await app.queues.push(await QueueLiveApp.jobClass(app.composedRoot, jobName), payload, { connection: "database" });
}

/** A note file of its own for one case, in the file's note directory. */
function newNoteFile(): string
{
    if (noteDirectory === undefined)
    {
        throw new Error("The note directory is made in beforeAll, which has not run.");
    }

    noteFileCount += 1;

    return joinPath(noteDirectory, `case-${noteFileCount}.jsonl`);
}

function notesMatching(noteFile: string, isWanted: (note: ProbeNote) => boolean): readonly ProbeNote[]
{
    return QueueLiveApp.notesIn(noteFile).filter(isWanted);
}

/** Waits for the first note `isWanted` accepts, and hands it back. */
async function waitForNote(
    noteFile: string,
    isWanted: (note: ProbeNote) => boolean,
    description: string,
    ceilingMs: number = 15_000
): Promise<ProbeNote>
{
    await waitUntil(() => notesMatching(noteFile, isWanted).length > 0, description, ceilingMs);

    const [wantedNote] = notesMatching(noteFile, isWanted);

    if (wantedNote === undefined)
    {
        throw new Error(`The note awaited until ${description} was written and then went missing.`);
    }

    return wantedNote;
}

function isStartNote(note: ProbeNote): boolean
{
    return note["started"] === true;
}

function isHookNote(note: ProbeNote): boolean
{
    return note["hook"] === "failed";
}

/** The note a `SleepJob` writes once its sleep ends, by its time or by its signal. */
function isSleepEndNote(note: ProbeNote): boolean
{
    return note["job"] === "SleepJob" && typeof note["aborted"] === "boolean";
}

/** The worker's lines on the `Queue` channel whose message holds `phrase`. */
function queueLinesWith(worker: SubprocessApp, phrase: string): readonly WorkerLogLine[]
{
    return QueueLiveApp.logLinesOf(worker).filter((line) => line.channel === "Queue" && line.message.includes(phrase));
}

async function rowsOf(sqlText: string, parameters: readonly DatabaseValue[] = []): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(sqlText, parameters)).rows;
}

/** What the jobs table holds, oldest first, as the cases read it. */
async function jobRows(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return await rowsOf(
        `select id, job, reserved_by, attempts, reserved_until is not null as has_lease,
            started_at is not null as has_started, last_error
        from ${QueueLiveApp.applicationRowsFrom(harness, "jobs")} order by created_at, id`
    );
}

async function failedRows(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return await rowsOf(
        `select id, job, failure_kind, error_class, error_message, attempts from ${QueueLiveApp.applicationRowsFrom(harness, "failed_jobs")} order by id`
    );
}

/** The one row of the jobs table, failing when it holds any other number. */
async function onlyJobRow(): Promise<Readonly<Record<string, unknown>>>
{
    const rows = await jobRows();

    if (rows.length !== 1 || rows[0] === undefined)
    {
        throw new Error(`Expected one row in the jobs table, but it holds ${rows.length}: ${Bun.inspect(rows)}`);
    }

    return rows[0];
}

/**
 * Waits until at least `DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS`, and a margin,
 * have passed since `firstPressAtMs`. The wait is the behaviour under test,
 * not a synchronisation: a second press counts as a press of its own only
 * once the window that merges deliveries of one press has closed.
 */
async function waitPastTheDuplicateDeliveryWindow(firstPressAtMs: number): Promise<void>
{
    const marginMs = 200;
    const remainingMs = firstPressAtMs + DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS + marginMs - Date.now();

    if (remainingMs > 0)
    {
        await Bun.sleep(remainingMs);
    }
}

/**
 * The backends the composed apps opened under `applicationName` whose last
 * statement was `statementText`, with whether each is encrypted.
 */
async function backendsLastRunning(applicationName: string, statementText: string): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return await rowsOf(
        `select activity.pid, ssl.ssl, ssl.version
        from pg_stat_activity as activity
        join pg_stat_ssl as ssl on ssl.pid = activity.pid
        where activity.application_name = $1 and activity.query = $2`,
        [applicationName, statementText]
    );
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    noteDirectory = await mkdtemp(joinPath(tmpdir(), "voltis-queue-worker-processes-notes-"));
});

afterAll(async () =>
{
    await harness.stop();

    if (noteDirectory !== undefined)
    {
        await rm(noteDirectory, { recursive: true, force: true });
    }
});

describe("queue:work processes", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    describe("a job that fails after its lease went to another worker", () =>
    {
        // Regression: a worker ran the failed() hook even when its lease had
        // been lost. Under LeaseLost.Retry with attempts left, the worker that
        // reclaimed the job ran it again and it finished, so failed() had run
        // for a job that never finally failed. Here the job blocks the main
        // thread while its lease is lost, so the lease thread's report of the
        // loss waits behind it, and the fenced renewal before the hook is
        // what finds the loss when the job fails.
        liveTest("runs no failed() hook and records nothing on the worker that lost it, and finishes on the worker that reclaims it, so failed() never runs", async () =>
        {
            const app = await bootApp(QUEUE_CONFIG);
            const noteFile = newNoteFile();

            await pushJob(app, "FailsWhileLeaseLostJob", { noteFile: noteFile, spinMs: 2_500 });

            const firstWorker = await QueueLiveApp.startWorker(app.composedRoot);

            await waitForNote(noteFile, (note) => note["spinning"] === true, "the job blocks its worker's main thread");

            // Another worker takes the row while the job blocks the main
            // thread, so the job is no longer reserved by the first worker.
            const handOver = await harness.adminExecute(
                `update ${QueueLiveApp.wholeTableOf(harness, "jobs")} set reserved_by = $1, reserved_until = now() + interval '1 minute'`,
                [OTHER_WORKER_ID]
            );

            expect(handOver.affectedCount).toBe(1);

            await waitUntil(
                () => queueLinesWith(firstWorker, LOG_PHRASES.hookSkippedAfterLostLease).length > 0
                    || notesMatching(noteFile, isHookNote).length > 0,
                "the first worker either skips the failed() hook or runs it",
                15_000
            );

            expect(notesMatching(noteFile, isHookNote)).toEqual([]);

            // Stopped, so everything it logged about the job has been read
            // before its output is judged.
            firstWorker.signal("SIGTERM");
            expect(await firstWorker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

            const handedOverRow = await onlyJobRow();
            const [skipWarning] = queueLinesWith(firstWorker, LOG_PHRASES.hookSkippedAfterLostLease);

            expect(skipWarning).toMatchObject({
                level: "warn",
                context: { job: "FailsWhileLeaseLostJob", jobId: handedOverRow["id"], worker: QueueLiveApp.workerIdOf(firstWorker) },
            });
            // The attempt ended in a failure, not an interruption, and the
            // worker tried to record nothing for it.
            expect(queueLinesWith(firstWorker, LOG_PHRASES.failureRecorded)).toEqual([]);
            expect(queueLinesWith(firstWorker, LOG_PHRASES.stoppedByLostLease)).toEqual([]);
            expect(notesMatching(noteFile, isHookNote)).toEqual([]);
            expect(await failedRows()).toEqual([]);
            expect(handedOverRow).toMatchObject({ reserved_by: OTHER_WORKER_ID, attempts: 1 });

            // The other worker's lease lapses, so a worker reclaims the job,
            // which has attempts left.
            await harness.adminExecute(`update ${QueueLiveApp.wholeTableOf(harness, "jobs")} set reserved_until = now() - interval '1 second'`);

            const rescuer = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await rescuer.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(QueueLiveApp.notesIn(noteFile).map((note) => ({ pid: note.pid, attempt: note["attempt"], finished: note["finished"] ?? false }))).toEqual([
                { pid: firstWorker.pid, attempt: 1, finished: false },
                { pid: rescuer.pid, attempt: 2, finished: true },
            ]);
            expect(queueLinesWith(rescuer, LOG_PHRASES.reclaimed)).toEqual([
                expect.objectContaining({ context: expect.objectContaining({ previousOwner: OTHER_WORKER_ID, attempt: 2 }) }),
            ]);
            expect(queueLinesWith(rescuer, "Job 'FailsWhileLeaseLostJob' finished.")).toHaveLength(1);
            expect(await jobRows()).toEqual([]);
            expect(await failedRows()).toEqual([]);
        }, 60_000);
    });

    describe("a failed() hook whose worker is killed before the failure is recorded", () =>
    {
        // failed() runs at least once: the hook runs before the failure is
        // recorded, so a crash between the two runs the hook again on the
        // worker that reclaims the job, rather than losing it.
        liveTest("runs again on the worker that reclaims the job, which fails it unrun with JobWorkerLostError (attempts-used), and the failure is recorded once", async () =>
        {
            const app = await bootApp(QUEUE_CONFIG);
            const noteFile = newNoteFile();

            await pushJob(app, "ProcCrashingFailedHookJob", { noteFile: noteFile });

            const doomedWorker = await QueueLiveApp.startWorker(app.composedRoot);
            const doomedWorkerId = QueueLiveApp.workerIdOf(doomedWorker);

            // The hook kills its own process after noting that it ran, and
            // before the worker could record the failure.
            expect(await doomedWorker.waitForExit()).toEqual({ exitCode: null, signalCode: "SIGKILL" });
            expect(notesMatching(noteFile, isHookNote)).toHaveLength(1);
            expect(await failedRows()).toEqual([]);
            expect(await onlyJobRow()).toMatchObject({ reserved_by: doomedWorkerId, attempts: 1, has_lease: true });

            const rescuer = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await rescuer.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(notesMatching(noteFile, isStartNote).map((note) => note.pid)).toEqual([doomedWorker.pid]);

            const hookRuns = notesMatching(noteFile, isHookNote);

            expect(hookRuns).toEqual([
                expect.objectContaining({ pid: doomedWorker.pid, isWorkerLoss: false, message: "fails into a failed() hook that kills its worker" }),
                expect.objectContaining({ pid: rescuer.pid, isWorkerLoss: true, reason: "attempts-used" }),
            ]);
            expect(String(hookRuns[1]?.["message"])).toContain("may have done its work. It has no attempts left.");

            const failed = await failedRows();

            expect(failed).toHaveLength(1);
            expect(failed[0]).toMatchObject({ job: expect.stringContaining("#ProcCrashingFailedHookJob"), failure_kind: "outcome-unknown", error_class: "JobWorkerLostError" });
            expect(String(failed[0]?.["error_message"])).toContain("It has no attempts left.");
            expect(await jobRows()).toEqual([]);
            // A reclaimed job that is failed rather than run is reported
            // once, by its failure, never also as a reclaim.
            expect(queueLinesWith(rescuer, LOG_PHRASES.reclaimed)).toEqual([]);
            expect(queueLinesWith(rescuer, "may have done its work. It has no attempts left.")).toEqual([
                expect.objectContaining({ level: "warn", context: expect.objectContaining({ failureKind: "outcome-unknown" }) }),
            ]);
        }, 45_000);
    });

    describe("a runOnce job whose worker is killed after it started", () =>
    {
        // A runOnce job's code must never run twice. Once its start is
        // claimed, a worker lost while running it leaves its outcome
        // unknown, so the worker that reclaims it fails it instead of
        // running it.
        liveTest("is failed unrun by the worker that reclaims it, as run-once-started and outcome-unknown, so handle() never starts twice", async () =>
        {
            const app = await bootApp(QUEUE_CONFIG);
            const noteFile = newNoteFile();

            await pushJob(app, "RunOnceSleepJob", { noteFile: noteFile });

            const doomedWorker = await QueueLiveApp.startWorker(app.composedRoot);

            await waitForNote(noteFile, isStartNote, "the runOnce job starts");
            // Its one start was claimed in the queue before handle() ran.
            expect(await onlyJobRow()).toMatchObject({ has_started: true, attempts: 1 });

            doomedWorker.signal("SIGKILL");
            expect(await doomedWorker.waitForExit()).toEqual({ exitCode: null, signalCode: "SIGKILL" });

            const rescuer = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await rescuer.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(notesMatching(noteFile, isStartNote).map((note) => note.pid)).toEqual([doomedWorker.pid]);
            expect(notesMatching(noteFile, isHookNote)).toEqual([
                expect.objectContaining({ pid: rescuer.pid, reason: "run-once-started" }),
            ]);
            expect(queueLinesWith(rescuer, "Job 'RunOnceSleepJob' started.")).toEqual([]);

            const failed = await failedRows();

            expect(failed).toHaveLength(1);
            expect(failed[0]).toMatchObject({ failure_kind: "outcome-unknown", error_class: "JobWorkerLostError" });
            expect(String(failed[0]?.["error_message"])).toContain("It runs once, so it does not run again.");
            expect(await jobRows()).toEqual([]);
            expect(queueLinesWith(rescuer, LOG_PHRASES.reclaimed)).toEqual([]);
            expect(queueLinesWith(rescuer, "It runs once, so it does not run again.")).toEqual([
                expect.objectContaining({ level: "warn", context: expect.objectContaining({ failureKind: "outcome-unknown" }) }),
            ]);
        }, 45_000);
    });

    describe("a job reclaimed under LeaseLost.Retry", () =>
    {
        // A reclaim under the default LeaseLost.Retry runs the job again, and
        // its earlier attempt may have done some of its work, so the
        // reclaiming worker says so, naming the worker that lost the job.
        liveTest("logs one warning on the reclaiming worker, naming the attempt it runs as and the previous owner, before it runs again", async () =>
        {
            const app = await bootApp(QUEUE_CONFIG);
            const noteFile = newNoteFile();

            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 2_000 });

            const doomedWorker = await QueueLiveApp.startWorker(app.composedRoot);
            const doomedWorkerId = QueueLiveApp.workerIdOf(doomedWorker);

            await waitForNote(noteFile, isStartNote, "the job starts on the first worker");

            const reservedRow = await onlyJobRow();

            expect(reservedRow).toMatchObject({ reserved_by: doomedWorkerId });

            doomedWorker.signal("SIGKILL");
            expect(await doomedWorker.waitForExit()).toEqual({ exitCode: null, signalCode: "SIGKILL" });

            const rescuer = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await rescuer.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

            const reclaimWarnings = queueLinesWith(rescuer, LOG_PHRASES.reclaimed);

            expect(reclaimWarnings).toHaveLength(1);
            expect(reclaimWarnings[0]).toMatchObject({
                level: "warn",
                context: {
                    job: "SleepJob",
                    jobId: reservedRow["id"],
                    attempt: 2,
                    worker: QueueLiveApp.workerIdOf(rescuer),
                    previousOwner: doomedWorkerId,
                },
            });
            expect(reclaimWarnings[0]?.message).toContain("the job runs again as attempt 2 of 3.");
            // The previous owner names the process that held the job.
            expect(doomedWorkerId).toContain(`:${doomedWorker.pid}:`);

            const [rerunStart] = queueLinesWith(rescuer, "Job 'SleepJob' started.");
            const starts = notesMatching(noteFile, isStartNote);

            expect(rerunStart).toBeDefined();
            expect(Date.parse(reclaimWarnings[0]?.ts ?? "")).toBeLessThanOrEqual(Date.parse(rerunStart?.ts ?? ""));
            expect(starts.map((note) => ({ pid: note.pid, attempt: note["attempt"] }))).toEqual([
                { pid: doomedWorker.pid, attempt: 1 },
                { pid: rescuer.pid, attempt: 2 },
            ]);
            expect(notesMatching(noteFile, isSleepEndNote)).toEqual([expect.objectContaining({ pid: rescuer.pid, aborted: false })]);
            expect(await jobRows()).toEqual([]);
            expect(await failedRows()).toEqual([]);
        }, 45_000);
    });

    describe("drain and signals", () =>
    {
        liveTest("the first SIGTERM drains: the running job finishes within worker.drainTimeout, the worker takes no other job, and it exits 0", async () =>
        {
            const app = await bootApp(QUEUE_CONFIG);
            const noteFile = newNoteFile();

            // Its one-second sleep starts before the signal is sent, so it
            // ends before the drain's 1.5-second timer, which starts once the
            // signal arrives.
            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 1_000 });

            const worker = await QueueLiveApp.startWorker(app.composedRoot);

            await waitForNote(noteFile, isStartNote, "the job starts");
            await pushJob(app, "NoteJob", { noteFile: noteFile, label: "queued before the stop" });
            worker.signal("SIGTERM");

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(notesMatching(noteFile, isSleepEndNote)).toEqual([expect.objectContaining({ aborted: false })]);
            expect(notesMatching(noteFile, (note) => note["job"] === "NoteJob")).toEqual([]);
            expect(await jobRows()).toEqual([
                expect.objectContaining({ job: expect.stringContaining("#NoteJob"), reserved_by: null, attempts: 0, has_lease: false }),
            ]);
            expect(queueLinesWith(worker, LOG_PHRASES.stopping)).toHaveLength(1);
            expect(queueLinesWith(worker, "Job 'SleepJob' finished.")).toHaveLength(1);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppedByDrain)).toEqual([]);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppingNow)).toEqual([]);
            expect(queueLinesWith(worker, LOG_PHRASES.workerStopped)).toEqual([
                expect.objectContaining({ context: expect.objectContaining({ reason: "stopped" }) }),
            ]);
        }, 30_000);

        liveTest.each<SubprocessSignal>(["SIGTERM", "SIGINT"])("a first %s drains: a job still running when worker.drainTimeout expires is stopped through its signal and put back, its attempt given back", async (signalName) =>
        {
            const app = await bootApp(QUEUE_CONFIG);
            const noteFile = newNoteFile();

            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 20_000 });

            const worker = await QueueLiveApp.startWorker(app.composedRoot);

            await waitForNote(noteFile, isStartNote, "the job starts");

            const pressedAtMs = Date.now();

            worker.signal(signalName);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

            const [sleepEnd] = notesMatching(noteFile, isSleepEndNote);

            expect(sleepEnd).toMatchObject({ aborted: true });
            // Stopped by the drain's timer: no sooner than the drain allows,
            // and long before the job's own twenty seconds.
            expect((sleepEnd?.at ?? 0) - pressedAtMs).toBeGreaterThanOrEqual(DRAIN_TIMEOUT_MS - CLOCK_READING_TOLERANCE_MS);
            expect((sleepEnd?.at ?? 0) - pressedAtMs).toBeLessThan(DRAIN_TIMEOUT_MS + 5_000);
            expect(await onlyJobRow()).toMatchObject({ reserved_by: null, attempts: 0, has_lease: false, last_error: null });
            expect(queueLinesWith(worker, LOG_PHRASES.stopping)).toHaveLength(1);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppedByDrain)).toEqual([
                expect.objectContaining({ level: "warn", context: expect.objectContaining({ job: "SleepJob" }) }),
            ]);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppingNow)).toEqual([]);
            expect(await failedRows()).toEqual([]);
        }, 30_000);

        liveTest("a second press after the duplicate-delivery window stops the running job at once, without waiting out worker.drainTimeout", async () =>
        {
            const app = await bootApp(LONG_DRAIN_QUEUE_CONFIG);
            const noteFile = newNoteFile();

            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 20_000 });

            const worker = await QueueLiveApp.startWorker(app.composedRoot);

            await waitForNote(noteFile, isStartNote, "the job starts");

            const firstPressAtMs = Date.now();

            worker.signal("SIGINT");
            await worker.waitForStandardOutput(LOG_PHRASES.stopping);
            await waitPastTheDuplicateDeliveryWindow(firstPressAtMs);

            const secondPressAtMs = Date.now();

            worker.signal("SIGINT");

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

            const [sleepEnd] = notesMatching(noteFile, isSleepEndNote);

            expect(sleepEnd).toMatchObject({ aborted: true });
            expect((sleepEnd?.at ?? 0) - secondPressAtMs).toBeLessThan(2_000);
            // Long before the ten-second drain would have stopped it.
            expect((sleepEnd?.at ?? 0) - firstPressAtMs).toBeLessThan(LONG_DRAIN_TIMEOUT_MS / 2);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppingNow)).toEqual([expect.objectContaining({ level: "warn" })]);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppedByDrain)).toHaveLength(1);
            expect(await onlyJobRow()).toMatchObject({ reserved_by: null, attempts: 0, has_lease: false });
        }, 30_000);

        // One Ctrl+C can reach a process more than once within milliseconds.
        // Two different signals are sent here, so neither delivery can be
        // merged by the operating system, and only the window can make them
        // one press.
        liveTest("a SIGTERM and a SIGINT within the duplicate-delivery window count as one press: the drain still waits out worker.drainTimeout", async () =>
        {
            const app = await bootApp(QUEUE_CONFIG);
            const noteFile = newNoteFile();

            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 20_000 });

            const worker = await QueueLiveApp.startWorker(app.composedRoot);

            await waitForNote(noteFile, isStartNote, "the job starts");

            const pressedAtMs = Date.now();

            worker.signal("SIGTERM");
            worker.signal("SIGINT");

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

            const [sleepEnd] = notesMatching(noteFile, isSleepEndNote);

            expect(sleepEnd).toMatchObject({ aborted: true });
            expect((sleepEnd?.at ?? 0) - pressedAtMs).toBeGreaterThanOrEqual(DRAIN_TIMEOUT_MS - CLOCK_READING_TOLERANCE_MS);
            expect(queueLinesWith(worker, LOG_PHRASES.stopping)).toHaveLength(1);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppingNow)).toEqual([]);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppedByDrain)).toHaveLength(1);
            expect(await onlyJobRow()).toMatchObject({ reserved_by: null, attempts: 0, has_lease: false });
        }, 30_000);
    });

    describe("an uncaught exception in a job's code", () =>
    {
        // Regression guard for the attempt it costs: a drain started by an
        // operator puts the running job back without counting its attempt,
        // and a fatal failure's drain must not, or a job whose code throws
        // outside its awaited code would be taken again for ever.
        liveTest("is logged as fatal, the drain leaves the stopped job reserved with its attempt counted, the worker exits 1, and the worker that reclaims the job runs it as its second attempt", async () =>
        {
            const app = await bootApp(QUEUE_CONFIG);
            const noteFile = newNoteFile();

            await pushJob(app, "ThrowsFromTimerJob", { noteFile: noteFile, sleepMs: 20_000, throwAfterMs: 100 });

            const worker = await QueueLiveApp.startWorker(app.composedRoot);

            await waitForNote(noteFile, isStartNote, "the job starts");

            expect(await worker.waitForExit()).toEqual({ exitCode: 1, signalCode: null });

            const fatalLines = QueueLiveApp.logLinesOf(worker).filter((line) => line.level === "fatal");

            expect(fatalLines).toHaveLength(1);
            expect(fatalLines[0]?.channel).toBe("Application");
            expect(JSON.stringify(fatalLines[0]?.context)).toContain("probe: thrown from a timer while the job runs");
            expect(queueLinesWith(worker, LOG_PHRASES.stoppingAfterFatalFailure)).toHaveLength(1);
            expect(queueLinesWith(worker, LOG_PHRASES.leftForItsLeaseAfterFatalFailure)).toHaveLength(1);
            expect(queueLinesWith(worker, LOG_PHRASES.stoppedByDrain)).toEqual([]);
            expect(queueLinesWith(worker, LOG_PHRASES.workerStopped)).toEqual([
                expect.objectContaining({ context: expect.objectContaining({ reason: "stopped-after-fatal-failure" }) }),
            ]);
            expect(notesMatching(noteFile, isSleepEndNote)).toEqual([]);
            expect(notesMatching(noteFile, (note) => note["job"] === "ThrowsFromTimerJob" && note["aborted"] === true)).toHaveLength(1);
            expect(await onlyJobRow()).toMatchObject({ attempts: 1, has_lease: true, last_error: null });
            expect((await onlyJobRow())["reserved_by"]).not.toBeNull();
            expect(await failedRows()).toEqual([]);

            const reclaimingWorker = await QueueLiveApp.startWorker(app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            await waitForNote(
                noteFile,
                (note) => note["job"] === "ThrowsFromTimerJob" && note["started"] === true && note["attempt"] === 2,
                "the reclaiming worker runs the job as its second attempt"
            );
            reclaimingWorker.signal("SIGTERM");
            await reclaimingWorker.waitForExit();
        }, 45_000);
    });

    describe("a worker over a TLS database connection", () =>
    {
        // The lease thread opens its own connection from the plain data the
        // driver hands it, so a TLS setting that reached only the app's pools
        // would leave the thread renewing in plaintext. The connection with
        // no ssl setting is the control: it shows that this server lets a
        // connection go unencrypted, so the encrypted reading is the
        // setting's doing.
        //
        // Each variant connects under a name of its own, so a backend the
        // other left behind for a moment is never read as this one's.
        liveTest.each([
            {
                setting: "ssl 'require'",
                applicationName: `${APPLICATION_NAME}-tls`,
                ssl: { mode: SslMode.Require },
                isEncrypted: true,
            },
            {
                setting: "no ssl setting",
                applicationName: `${APPLICATION_NAME}-plaintext`,
                ssl: undefined,
                isEncrypted: false,
            },
        ])("with $setting runs a job, and its lease thread's own connection is encrypted: $isEncrypted", async ({ applicationName, ssl, isEncrypted }) =>
        {
            const app = await bootApp(QUEUE_CONFIG, { applicationName: applicationName, ...(ssl === undefined ? {} : { ssl: ssl }) });
            const noteFile = newNoteFile();
            const renewalPlan = (await app.queues.workableDriverFor("database")).leaseRenewalPlan("any-worker");

            // Long enough for the thread to renew the lease twice.
            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 2_500 });

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            // Only the lease thread runs the renewal statement while a job
            // runs: the main thread runs it only before a failed() hook, or
            // once the lease thread has died.
            const threadBackends = await waitForValue(
                async () => await backendsLastRunning(applicationName, renewalPlan.statementText),
                (backends) => backends.length > 0,
                "the lease thread renews the running job's lease",
                10_000
            );

            expect(threadBackends).toHaveLength(1);
            expect(threadBackends[0]?.["ssl"]).toBe(isEncrypted);

            if (isEncrypted)
            {
                expect(String(threadBackends[0]?.["version"])).toStartWith("TLS");
            }

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(notesMatching(noteFile, isSleepEndNote)).toEqual([expect.objectContaining({ pid: worker.pid, aborted: false })]);
            expect(queueLinesWith(worker, "Job 'SleepJob' finished.")).toHaveLength(1);
            expect(await jobRows()).toEqual([]);
        }, 45_000);
    });
});
