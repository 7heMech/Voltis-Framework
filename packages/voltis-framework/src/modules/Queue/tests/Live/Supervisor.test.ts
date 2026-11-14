import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import { RestartPolicy } from "@voltis/modules/Queue/Supervisor/RestartPolicy";
import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";
import type { QueueStatusSnapshot, WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import { DEFAULT_SHUTDOWN_TIMEOUT_MS } from "@voltis/modules/System/Config/ShutdownConfig";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { waitForValue, waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { RunningProcesses } from "@voltis/modules/Testing/Internal/Process/RunningProcesses";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { ExitCodeExpectationOptions, SubprocessRun } from "@voltis/modules/Testing/Internal/Process/SubprocessRun";
import { DetachedQueueReaper } from "@voltis/modules/Testing/Internal/Queue/DetachedQueueReaper";
import { QueueInstanceFiles } from "@voltis/modules/Testing/Internal/Queue/QueueInstanceFiles";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { ProbeNote, WorkerLogLine } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * The queue supervisor as an operator meets it: `queue:start` run as a
 * real process of the queue's live fixture, leaving a detached supervisor
 * that keeps real `queue:work` processes running against Postgres. What
 * only real processes can show is pinned here:
 *
 * - a worker that cannot start failing the whole start, with what the
 *   workers wrote echoed free of control characters;
 * - workers sharing jobs;
 * - a crashed worker, killed from outside or by its own lease thread past
 *   a job's deadline, restarted after the first backoff, and a planned
 *   recycle replaced at once;
 * - workers that stop themselves once their supervisor is killed, and the
 *   next start taking over the lock the killed supervisor left;
 * - a supervisor that does not answer SIGTERM force-killed by `queue:stop`;
 * - how the supervisor counts the signals it is sent, and passes a later
 *   one on to its workers;
 * - the supervisor running without booting the app, from `main.ts` and
 *   from the built bundle, its last log lines reaching its capture log.
 *
 * The supervisor's parts are pinned through their seams by the unit
 * suites, and the control commands' other cases by their own live suite.
 *
 * Each case composes `queue-live-app` with this file's overrides
 * (`fixtures/queue-live-supervisor/overrides/`): a queue config that
 * keeps no finished jobs and adds a connection whose tables nobody
 * creates, and a logging config with a file transport, since a supervised
 * worker runs detached and its console transport is suppressed. The case
 * reads the supervisor's state from its status file and pid file, its own
 * log lines from the queue's capture log, and each worker's from that
 * file.
 *
 * Every composed root is registered with `DetachedQueueReaper` before its
 * first `queue:start`, so a supervisor that a failing case leaves behind,
 * in a session of its own, is killed with its workers after the case.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

/** An app composed over the queue's live fixture and booted in this process, to install the tables and queue jobs. */
type BootedApp = {
    readonly composedRoot: string;
    readonly queues: QueueManager;
};

/** One line the `SupervisorBoot` module writes each time the app boots: who booted it, with which arguments. */
type BootNote = {
    readonly pid: number;
    readonly argv: readonly string[];
};

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_supervisor" });

/** The name the composed apps' connections show in `pg_stat_activity`. */
const APPLICATION_NAME: string = "voltis-live-queue-supervisor";

/** The committed override files this file composes over `queue-live-app`. */
const OVERRIDES: LiveAppBase = {
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    fixtureName: "queue-live-supervisor",
};

/** This file's queue settings: finished jobs not kept, a 1.5-second drain, and the `missing` connection. */
const QUEUE_CONFIG: string = "config/queue.ts";

/** As {@link QUEUE_CONFIG}, with a drain of 10 seconds. */
const LONG_DRAIN_QUEUE_CONFIG: string = "config/queue-long-drain.ts";

/** `worker.drainTimeout` in {@link QUEUE_CONFIG}. */
const DRAIN_TIMEOUT_MS: number = 1_500;

/** `worker.drainTimeout` in {@link LONG_DRAIN_QUEUE_CONFIG}. */
const LONG_DRAIN_TIMEOUT_MS: number = 10_000;

/** The module that notes every boot of the app, composed in by the cases that ask whether a process booted. */
const BOOT_NOTES_MODULE: string = "modules/SupervisorBoot/SupervisorBootModule.ts";

/** Where every supervised worker of a case writes its log records, as JSON lines, relative to the app's root. */
const WORKER_LOG_PATH: string = "storage/logs/supervised-workers.log";

/** Where the `SupervisorBoot` module notes each boot, relative to the app's root. */
const BOOT_NOTES_PATH: string = "storage/supervisor-boots.jsonl";

/** The entry `queue:start --dist` runs, relative to the app's root. */
const BUNDLE_ENTRY_PATH: string = "dist/main.compiled.js";

/** The framework package, which a composed root links in as `node_modules/voltis` so a build can resolve it. */
const FRAMEWORK_PACKAGE_PATH: string = fileURLToPath(new URL("../../../../../", import.meta.url));

/**
 * How long after one signal another counts as a copy of it, as the
 * supervisor and each worker count them.
 */
const DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS: number = 500;

/**
 * How far a time read from a file another process wrote may fall short of
 * a time read here: both come from the system clock, in whole
 * milliseconds, and a timer can fire a little before its delay.
 */
const CLOCK_READING_TOLERANCE_MS: number = 25;

/**
 * How much later than its backoff a slot's restart may be planned: the
 * supervisor reads the clock twice, once to record the exit and once to
 * plan the restart, a moment apart.
 */
const RESTART_PLANNING_TOLERANCE_MS: number = 50;

/** How long one command may take to exit: `queue:start` alone waits up to 60 seconds for its workers. */
const COMMAND_EXIT_TIMEOUT_MS: number = 90_000;

/** How long a whole case may take: several processes boot one after another. */
const CASE_TIMEOUT_MS: number = 90_000;

/** The phrases only one of the supervisor's log lines writes, each pinning the path that wrote it. */
const SUPERVISOR_PHRASES = {
    failedBeforeReady: "before it was ready, so the queue workers could not start, and the other workers are stopped.",
    stoppedAfterFailedStart: "The queue supervisor stopped, because a worker failed before it was ready.",
    stopped: "The queue supervisor stopped.",
    firstSignal: "so the queue workers are stopped once their running jobs finish.",
    repeatedSignal: "again, so each queue worker is told to stop its running job now.",
    restartedAfterBackoff: "so it is restarted in",
    recycled: "recycled itself as planned, and is replaced.",
} as const;

/** The phrases only one of a worker's log lines writes. */
const WORKER_PHRASES = {
    supervisorGone: "The queue worker's supervisor has gone: its channel to the supervisor closed",
    stopping: "The queue worker is stopping: it takes no more jobs, and lets the running job finish.",
    stoppingNow: "The queue worker is stopping now: the running job is stopped without waiting.",
    stopped: "The queue worker stopped: ",
} as const;

/** An entry whose workers write terminal control characters to their stderr, then fail before they are ready. */
const NOISY_WORKER_ENTRY: string = "supervisor-entry-noisy-worker.ts";

/** The line a {@link NOISY_WORKER_ENTRY} worker writes, as an echo shows it once its control characters are removed. */
const SANITISED_NOISY_WORKER_LINE: string = "SupervisorNoisyWorker ]0;spoofed title[2Jfailed: [31mred[0m";

/** What `queue:start` prints once its workers could not start and it has checked nothing was left. */
const NOTHING_LEFT_RUNNING: string = "The queue workers could not start (the supervisor exited with code 1) — nothing is left running.";

let noteDirectory: string | undefined;
let noteFileCount: number = 0;

function overrideFile(relativePath: string): { readonly copyFrom: string }
{
    return { copyFrom: LiveApp.overridePath(relativePath, OVERRIDES) };
}

function qualified(tableName: string): string
{
    return `"${harness.schemaName}"."${tableName}"`;
}

/**
 * Composes the queue's live fixture with this file's logging config, the
 * queue config named and the case's own overrides, registers the root
 * with the reaper before any supervisor can start from it, boots it in
 * this process and creates the `database` connection's tables.
 */
async function bootApp(options: { readonly queueConfig?: string; readonly overrides?: FixtureOverrides } = {}): Promise<BootedApp>
{
    const composedRoot = await QueueLiveApp.compose(harness, APPLICATION_NAME, {
        "config/queue.ts": overrideFile(options.queueConfig ?? QUEUE_CONFIG),
        "config/logging.ts": overrideFile("config/logging-console-and-file.ts"),
        ...(options.overrides ?? {}),
    });

    DetachedQueueReaper.registerRoot(composedRoot);

    const application = await LiveApp.boot(composedRoot);
    const queues = await application.container.resolve(QueueManager);

    await (await queues.tableInstallerFor("database")).install();

    return { composedRoot: composedRoot, queues: queues };
}

/** Queues the probe job `jobName` on the `database` connection. */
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

function isStartNote(note: ProbeNote): boolean
{
    return note["started"] === true;
}

/** The note a `SleepJob` writes once its sleep ends, by its time or by its signal. */
function isSleepEndNote(note: ProbeNote): boolean
{
    return note["job"] === "SleepJob" && typeof note["aborted"] === "boolean";
}

/**
 * Runs one command of the composed app as a real process, from its
 * `main.ts`, with its logs on the console and in the worker log file, and
 * waits for it to exit. `environment` is layered over that.
 */
async function runCommand(
    composedRoot: string,
    commandArguments: readonly string[],
    environment: Readonly<Record<string, string>> = {}
): Promise<SubprocessRun>
{
    return await SubprocessApp.runToExit(composedRoot, {
        arguments: commandArguments,
        env: { ...QueueLiveApp.CONSOLE_LOGGING, ...environment },
        exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
    });
}

/**
 * The exit-code assertion's options that show the queue's capture log
 * below a failed run's streams: a supervisor and its workers write their
 * raw output there, never to the command that started them.
 */
function showingCaptureLogOf(composedRoot: string): ExitCodeExpectationOptions
{
    return {
        alsoShow: [{ label: "queue capture log", read: () => QueueInstanceFiles.captureLogTextOf(composedRoot) }],
    };
}

/**
 * Runs `queue:start` on the `database` connection with the arguments
 * given, fails the case unless every worker is taking jobs when it
 * returns, and hands back the status the supervisor published.
 */
async function startWorkers(app: BootedApp, startArguments: readonly string[]): Promise<QueueStatusSnapshot>
{
    const run = await runCommand(app.composedRoot, ["queue:start", "--connection=database", ...startArguments]);

    run.expectExitCode(0, showingCaptureLogOf(app.composedRoot));

    return QueueInstanceFiles.requireStatusOf(app.composedRoot);
}

/**
 * Polls the supervisor's status until it can be read and `isWanted`
 * accepts it, and hands that status back; fails naming what never
 * happened, and the last status read.
 */
async function waitForStatus(
    composedRoot: string,
    isWanted: (snapshot: QueueStatusSnapshot) => boolean,
    description: string,
    ceilingMs: number
): Promise<QueueStatusSnapshot>
{
    const snapshot = await waitForValue(
        () => QueueInstanceFiles.statusOf(composedRoot),
        (readSnapshot) => readSnapshot !== null && isWanted(readSnapshot),
        description,
        ceilingMs
    );

    if (snapshot === null)
    {
        throw new Error(`The supervisor's status was accepted while waiting until ${description}, then read as missing.`);
    }

    return snapshot;
}

/** The slot `slotNumber` of `snapshot`, failing the case when the snapshot has none. */
function slotOf(snapshot: QueueStatusSnapshot | null, slotNumber: number): WorkerSlotSnapshot
{
    const slot = snapshot?.workers.find((worker) => worker.slot === slotNumber);

    if (slot === undefined)
    {
        throw new Error(`The supervisor's status has no slot ${slotNumber}: ${Bun.inspect(snapshot)}`);
    }

    return slot;
}

/** The capture log's lines holding `phrase`. */
function captureLinesWith(composedRoot: string, phrase: string): readonly string[]
{
    return QueueInstanceFiles.captureLogTextOf(composedRoot).split("\n").filter((line) => line.includes(phrase));
}

/** Every record the case's supervised workers have logged so far, from the one file they share. */
function workerLogLinesOf(composedRoot: string): readonly WorkerLogLine[]
{
    const workerLogPath = joinPath(composedRoot, WORKER_LOG_PATH);

    if (existsSync(workerLogPath) === false)
    {
        return [];
    }

    return QueueLiveApp.logLinesOf({ standardOutput: readFileSync(workerLogPath, "utf-8"), standardError: "" });
}

/**
 * The `Queue` lines the worker of `workerPid` logged holding `phrase`,
 * told apart by the worker id each carries, which holds its pid.
 */
function workerLinesWith(composedRoot: string, workerPid: number, phrase: string): readonly WorkerLogLine[]
{
    return workerLogLinesOf(composedRoot).filter((line) =>
        line.channel === "Queue"
        && line.message.includes(phrase)
        && String(line.context["worker"]).includes(`:${workerPid}:`)
    );
}

function bootNotesOf(composedRoot: string): readonly BootNote[]
{
    const bootNotesPath = joinPath(composedRoot, BOOT_NOTES_PATH);

    if (existsSync(bootNotesPath) === false)
    {
        return [];
    }

    return readFileSync(bootNotesPath, "utf-8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as BootNote);
}

/** `commandWords` with the entry it runs (its second word) as a real path, so two spellings of one file compare equal. */
function withRealEntryPath(commandWords: readonly string[]): readonly string[]
{
    const [program = "", entry = "", ...rest] = commandWords;

    return [program, realpathSync(entry), ...rest];
}

/**
 * Waits until at least `DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS`, and a margin,
 * have passed since `firstSignalAtMs`. The wait is the behaviour under
 * test, not a synchronisation: a later signal counts as a signal of its
 * own only once the window that merges copies of one has closed.
 */
async function waitPastTheDuplicateDeliveryWindow(firstSignalAtMs: number): Promise<void>
{
    const marginMs = 200;
    const remainingMs = firstSignalAtMs + DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS + marginMs - Date.now();

    if (remainingMs > 0)
    {
        await Bun.sleep(remainingMs);
    }
}

/** Waits until the supervisor and every one of `workerPids` have exited. */
async function waitUntilAllGone(supervisorPid: number, workerPids: readonly number[], ceilingMs: number): Promise<void>
{
    await waitUntil(
        () => [supervisorPid, ...workerPids].every((pid) => RunningProcesses.isRunning(pid) === false),
        `the supervisor (pid ${supervisorPid}) and its workers (pids ${workerPids.join(", ")}) have exited`,
        ceilingMs
    );
}

/** How many milliseconds after a slot's last worker ended its next one is planned to start. */
function plannedRestartDelayMsOf(slot: WorkerSlotSnapshot): number
{
    if (slot.restartsAt === null || slot.lastExit === null)
    {
        throw new Error(`Slot ${slot.slot} plans no restart: ${Bun.inspect(slot)}`);
    }

    return Date.parse(slot.restartsAt) - Date.parse(slot.lastExit.at);
}

async function jobRows(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(
        `select id, job, reserved_by, attempts from ${qualified("jobs")} order by created_at, id`
    )).rows;
}

/**
 * Waits until the jobs table is empty, failing with the rows left. A job
 * writes its last note inside `handle()`, before its worker records the
 * outcome, so a read taken as soon as that note appears can still find the
 * job's row, reserved by a worker that is about to move it.
 */
async function waitForEmptyJobsTable(): Promise<void>
{
    await waitForValue(jobRows, (rows) => rows.length === 0, "every job's worker has recorded its outcome, leaving the jobs table empty", 5_000);
}

async function failedRowCount(): Promise<number>
{
    const result = await harness.adminExecute(`select count(*)::int as row_count from ${qualified("failed_jobs")}`);

    return (result.rows[0] as { readonly row_count: number }).row_count;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    noteDirectory = await mkdtemp(joinPath(tmpdir(), "voltis-queue-supervisor-notes-"));
});

afterAll(async () =>
{
    await harness.stop();

    if (noteDirectory !== undefined)
    {
        await rm(noteDirectory, { recursive: true, force: true });
    }
});

describe("the queue supervisor as a process", () =>
{
    // Registered in this order: the reaper reads each supervisor's files
    // from its composed root, and kills it with its workers, before
    // SubprocessApp's and LiveApp's teardowns remove the roots.
    DetachedQueueReaper.installTeardown();
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    beforeEach(async () =>
    {
        if (liveDatabaseTestsEnabled() === false)
        {
            return;
        }

        await harness.resetFileSchemas();
    });

    describe("starting", () =>
    {
        // queue:start is all or nothing: a deploy whose workers cannot boot
        // fails in the operator's terminal, rather than leaving a
        // supervisor restarting broken workers once a minute.
        liveTest.each([
            {
                connection: "missing",
                cause: "QueueTablesMissingError: Queue connection 'missing' is missing one or more of its tables: " +
                    "sup_missing_jobs, sup_missing_failed_jobs, sup_missing_job_schedules. Create them with " +
                    "'queue:install-tables --connection=missing'",
            },
            {
                // queue:start refuses a --connection only for its characters:
                // whether config/queue.ts declares the name is found only
                // once the app boots, so an undeclared one fails at the worker.
                connection: "nonexistent",
                cause: "UnknownQueueConnectionError: No queue connection named 'nonexistent' is configured. " +
                    "Configured connections: sync, database, missing.",
            },
        ])("a worker that cannot start on the '$connection' connection fails queue:start with exit 1 and the worker's reason, and leaves no supervisor, worker or instance file", async ({ connection, cause }) =>
        {
            const app = await bootApp();
            const run = await runCommand(app.composedRoot, ["queue:start", "--workers=2", `--connection=${connection}`]);

            run.expectExitCode(1, showingCaptureLogOf(app.composedRoot));
            expect(run.standardError).toContain(NOTHING_LEFT_RUNNING);
            // The capture tail queue:start prints carries the worker's own
            // reason, written to the capture log it shares.
            expect(run.standardError).toContain(cause);
            // Checked as queue:start returns, never waited for: all or
            // nothing means nothing is left by then.
            expect(RunningProcesses.startedFrom(app.composedRoot)).toEqual([]);
            expect(existsSync(new QueuePidFile(app.composedRoot).path)).toBe(false);
            expect(existsSync(new QueueStatusFile(app.composedRoot).path)).toBe(false);
            // One worker failing first stops the start; whichever exits
            // after is heard as stopped, never as a second failed start.
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.failedBeforeReady)).toHaveLength(1);
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.stoppedAfterFailedStart)).toHaveLength(1);
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.restartedAfterBackoff)).toEqual([]);
        }, CASE_TIMEOUT_MS);

        // The capture log is written by other processes, so queue:start
        // echoes its tail line by line with every control character
        // removed: a worker's output can never retitle the terminal, clear
        // it, recolour it or overwrite the line before it.
        liveTest("a worker that writes terminal control characters as it fails is echoed by queue:start with every one removed, the capture log keeping what was written", async () =>
        {
            const app = await bootApp({ overrides: { [NOISY_WORKER_ENTRY]: overrideFile(NOISY_WORKER_ENTRY) } });
            const run = await runCommand(app.composedRoot, [
                "queue:start", "--workers=2", "--connection=database", `--entry=${NOISY_WORKER_ENTRY}`,
            ]);

            run.expectExitCode(1, showingCaptureLogOf(app.composedRoot));
            expect(run.standardError).toContain(NOTHING_LEFT_RUNNING);
            expect(run.standardError).toContain(`${SANITISED_NOISY_WORKER_LINE}\n`);
            // Newlines are the only control characters left: one per line.
            expect(run.standardError).not.toMatch(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/u);
            expect(QueueInstanceFiles.captureLogTextOf(app.composedRoot)).toContain("\u001B]0;spoofed title\u0007\u001B[2J\rfailed: ");
            expect(RunningProcesses.startedFrom(app.composedRoot)).toEqual([]);
        }, CASE_TIMEOUT_MS);

        liveTest("three workers all report ready, each with the stop budget its config gives, and share nine jobs between them, each run once", async () =>
        {
            const app = await bootApp();
            const run = await runCommand(app.composedRoot, ["queue:start", "--workers=3", "--connection=database"]);

            run.expectExitCode(0, showingCaptureLogOf(app.composedRoot));

            const started = QueueInstanceFiles.requireStatusOf(app.composedRoot);
            const workerPids = QueueInstanceFiles.workerPidsOf(started);

            expect(run.standardOutput).toContain(`Queue workers running — supervisor pid ${started.pid}, 3 worker(s)`);

            for (const worker of started.workers)
            {
                expect(run.standardOutput).toContain(`Worker ${worker.slot}: pid ${worker.pid}`);
            }

            expect(started.workers).toEqual([1, 2, 3].map((slotNumber, index) => ({
                slot: slotNumber,
                pid: workerPids[index],
                state: WorkerSlotState.Running,
                restarts: 0,
                restartsAt: null,
                lastExit: null,
            })));
            expect(new Set(workerPids).size).toBe(3);
            expect(workerPids.every((pid) => RunningProcesses.isRunning(pid))).toBe(true);
            expect(QueueInstanceFiles.lockPidOf(app.composedRoot)).toBe(started.pid);
            expect(RunningProcesses.isRunning(started.pid)).toBe(true);
            expect(started.startOptions).toEqual({ workers: 3, connection: "database", queues: null, maxJobs: null, maxSeconds: null });
            // Each worker's ready report carried its own budget across the
            // channel: this config's drain, the default shutdown ceiling and
            // the buffer, far below the fallback for a worker that never
            // reported one. The supervisor adds the wait for a kill.
            expect(started.stopBudgetMs).toBe(
                WorkerStopBudget.of(DRAIN_TIMEOUT_MS, DEFAULT_SHUTDOWN_TIMEOUT_MS) + ProcessTerminator.FORCED_KILL_WAIT_MS
            );

            const noteFile = newNoteFile();

            // Each job holds its worker for 1.5 seconds, far longer than the
            // 200 ms poll, so no one worker can take them all.
            for (let jobIndex = 0; jobIndex < 9; jobIndex += 1)
            {
                await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 1_500 });
            }

            await waitUntil(() => notesMatching(noteFile, isSleepEndNote).length === 9, "the nine jobs have finished", 30_000);

            const starts = notesMatching(noteFile, isStartNote);

            expect(starts).toHaveLength(9);
            expect(starts.every((note) => note["attempt"] === 1)).toBe(true);
            expect(notesMatching(noteFile, isSleepEndNote).every((note) => note["aborted"] === false)).toBe(true);
            expect(new Set(starts.map((note) => note.pid))).toEqual(new Set(workerPids));
            await waitForEmptyJobsTable();
            expect(await failedRowCount()).toBe(0);
            // Nothing was replaced while the jobs ran.
            expect(QueueInstanceFiles.workerPidsOf(QueueInstanceFiles.requireStatusOf(app.composedRoot))).toEqual(workerPids);
        }, CASE_TIMEOUT_MS);
    });

    describe("restarting a worker", () =>
    {
        liveTest("a worker killed with SIGKILL leaves its slot failing with the signal, and is replaced no sooner than the first backoff, with one restart, the other slots untouched", async () =>
        {
            const app = await bootApp();
            const started = await startWorkers(app, ["--workers=3"]);
            const victim = slotOf(started, 2);

            process.kill(QueueInstanceFiles.workerPidIn(victim), "SIGKILL");

            const failing = slotOf(await waitForStatus(
                app.composedRoot,
                (snapshot) => slotOf(snapshot, 2).state === WorkerSlotState.Failing,
                "the killed worker's slot shows failing",
                5_000
            ), 2);

            expect(failing).toMatchObject({
                slot: 2,
                pid: null,
                state: WorkerSlotState.Failing,
                restarts: 0,
                lastExit: { code: null, signal: "SIGKILL" },
            });
            // The first crash after a ready worker waits the first backoff.
            expect(plannedRestartDelayMsOf(failing)).toBeGreaterThanOrEqual(RestartPolicy.FIRST_RESTART_DELAY_MS);
            expect(plannedRestartDelayMsOf(failing)).toBeLessThan(RestartPolicy.FIRST_RESTART_DELAY_MS + RESTART_PLANNING_TOLERANCE_MS);

            const replacementSeen = await waitForStatus(
                app.composedRoot,
                (snapshot) => slotOf(snapshot, 2).pid !== null,
                "a replacement worker is started in the slot",
                10_000
            );
            const replacementSeenAtMs = Date.now();

            expect(replacementSeenAtMs).toBeGreaterThanOrEqual(Date.parse(failing.restartsAt ?? "") - CLOCK_READING_TOLERANCE_MS);
            expect(slotOf(replacementSeen, 2).pid).not.toBe(victim.pid);

            const restarted = await waitForStatus(
                app.composedRoot,
                (snapshot) => slotOf(snapshot, 2).state === WorkerSlotState.Running,
                "the replacement worker is taking jobs",
                20_000
            );

            expect(slotOf(restarted, 2)).toEqual({
                slot: 2,
                pid: slotOf(replacementSeen, 2).pid,
                state: WorkerSlotState.Running,
                restarts: 1,
                restartsAt: null,
                lastExit: failing.lastExit,
            });
            expect(RunningProcesses.isRunning(QueueInstanceFiles.workerPidIn(slotOf(restarted, 2)))).toBe(true);
            expect([slotOf(restarted, 1), slotOf(restarted, 3)]).toEqual([slotOf(started, 1), slotOf(started, 3)]);
            expect(restarted.pid).toBe(started.pid);
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.restartedAfterBackoff)).toEqual([
                expect.stringContaining(
                    `Worker 2 was ended by SIGKILL, so it is restarted in ${RestartPolicy.FIRST_RESTART_DELAY_MS} ms.`
                ),
            ]);
        }, CASE_TIMEOUT_MS);

        // A worker whose job blocks its main thread past the job's timeout
        // is killed by its own lease thread, from inside. To the supervisor
        // that is a crash like any other: the slot is not abandoned, and
        // the job's lease lapses for the replacement to reclaim.
        liveTest("a worker its own lease thread kills past a job's deadline is restarted after the first backoff, and its replacement reclaims the job and finishes it as its second attempt", async () =>
        {
            const app = await bootApp();
            const started = await startWorkers(app, ["--workers=1"]);
            const blockedWorkerPid = QueueInstanceFiles.workerPidIn(slotOf(started, 1));
            const noteFile = newNoteFile();

            await pushJob(app, "ThreadBlocksFirstAttemptJob", { noteFile: noteFile });
            await waitUntil(() => notesMatching(noteFile, isStartNote).length > 0, "the blocking job has started", 15_000);

            const [blockedJob] = await jobRows();
            const blockedAtMs = performance.now();
            const failing = slotOf(await waitForStatus(
                app.composedRoot,
                (snapshot) => slotOf(snapshot, 1).state === WorkerSlotState.Failing,
                "the blocked worker's slot shows failing",
                2_000 + LeaseThread.DEADLINE_GRACE_MS + 15_000
            ), 1);
            const killedAfterMs = performance.now() - blockedAtMs;

            // Killed at the job's two-second timeout plus the grace, never
            // sooner, so the kill was the deadline's.
            expect(killedAfterMs).toBeGreaterThanOrEqual(2_000 + LeaseThread.DEADLINE_GRACE_MS - 1_000);
            expect(failing).toMatchObject({ pid: null, restarts: 0, lastExit: { code: null, signal: "SIGKILL" } });
            expect(plannedRestartDelayMsOf(failing)).toBeGreaterThanOrEqual(RestartPolicy.FIRST_RESTART_DELAY_MS);
            expect(plannedRestartDelayMsOf(failing)).toBeLessThan(RestartPolicy.FIRST_RESTART_DELAY_MS + RESTART_PLANNING_TOLERANCE_MS);
            // The thread's line reaches the capture log through the worker's
            // stderr, since its main thread could not log.
            expect(captureLinesWith(app.composedRoot, "past its timeout, and the worker's main thread is not responding")).toEqual([
                `[Voltis][Queue] Job 'ThreadBlocksFirstAttemptJob' (${String(blockedJob?.["id"])}) is still running ` +
                `${LeaseThread.DEADLINE_GRACE_MS}ms past its timeout, and the worker's main thread is not responding, so ` +
                "the worker process is being killed. The job's lease will lapse, and another worker will reclaim it.",
            ]);
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.restartedAfterBackoff)).toEqual([
                expect.stringContaining(
                    `Worker 1 was ended by SIGKILL, so it is restarted in ${RestartPolicy.FIRST_RESTART_DELAY_MS} ms.`
                ),
            ]);

            await waitUntil(
                () => notesMatching(noteFile, (note) => note["finished"] === true).length > 0,
                "the replacement worker has finished the reclaimed job",
                30_000
            );

            const restarted = slotOf(QueueInstanceFiles.requireStatusOf(app.composedRoot), 1);

            expect(restarted).toMatchObject({ state: WorkerSlotState.Running, restarts: 1, lastExit: failing.lastExit });
            expect(QueueLiveApp.notesIn(noteFile).map((note) => ({ pid: note.pid, attempt: note["attempt"] }))).toEqual([
                { pid: blockedWorkerPid, attempt: 1 },
                { pid: QueueInstanceFiles.workerPidIn(restarted), attempt: 2 },
            ]);
            await waitForEmptyJobsTable();
            expect(await failedRowCount()).toBe(0);
        }, CASE_TIMEOUT_MS);

        liveTest("with --max-jobs=1 each worker recycles itself after its one job and is replaced at once: its slot is never failing, never waits a backoff, and counts each recycle", async () =>
        {
            const app = await bootApp();
            const started = await startWorkers(app, ["--workers=1", "--max-jobs=1"]);
            const noteFile = newNoteFile();
            const slotStatesSeen = new Set<string>();
            let hasPlannedARestart = false;

            expect(started.startOptions.maxJobs).toBe(1);

            for (const label of ["first", "second", "third"])
            {
                await pushJob(app, "NoteJob", { noteFile: noteFile, label: label });
            }

            // Every status read while the three workers come and go is
            // recorded, so a slot that waited a backoff, however briefly,
            // is seen.
            await waitUntil(() =>
            {
                const snapshot = QueueInstanceFiles.statusOf(app.composedRoot);

                if (snapshot === null)
                {
                    return false;
                }

                const slot = slotOf(snapshot, 1);

                slotStatesSeen.add(slot.state);
                hasPlannedARestart = hasPlannedARestart || slot.restartsAt !== null;

                return slot.restarts === 3 && slot.state === WorkerSlotState.Running;
            }, "the slot has replaced three recycled workers and its fourth is taking jobs", 60_000);

            const recycled = slotOf(QueueInstanceFiles.requireStatusOf(app.composedRoot), 1);
            const notes = QueueLiveApp.notesIn(noteFile);
            const jobPids = notes.map((note) => note.pid);

            expect(slotStatesSeen.has(WorkerSlotState.Failing)).toBe(false);
            expect(hasPlannedARestart).toBe(false);
            expect(recycled.lastExit).toMatchObject({ code: 0, signal: null });
            expect(notes.map((note) => note["label"]).sort()).toEqual(["first", "second", "third"]);
            // Each job was taken by a worker of its own, none of them the
            // one now waiting for a job.
            expect(new Set(jobPids).size).toBe(3);
            expect(jobPids).not.toContain(recycled.pid);

            for (const jobPid of jobPids)
            {
                expect(RunningProcesses.isRunning(jobPid)).toBe(false);
                expect(workerLinesWith(app.composedRoot, jobPid, WORKER_PHRASES.stopped)).toEqual([
                    expect.objectContaining({ context: expect.objectContaining({ reason: "max-jobs" }) }),
                ]);
            }

            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.recycled)).toHaveLength(3);
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.restartedAfterBackoff)).toEqual([]);
            expect(await jobRows()).toEqual([]);
        }, CASE_TIMEOUT_MS);
    });

    describe("losing the supervisor", () =>
    {
        // Nothing would replace a worker whose supervisor has gone once it
        // recycled, and nothing would stop it, so it stops itself: draining,
        // so a running job still finishes.
        liveTest("once the supervisor is killed with SIGKILL, each worker hears its channel close and stops itself, letting its running job finish", async () =>
        {
            const app = await bootApp();
            const started = await startWorkers(app, ["--workers=2"]);
            const workerPids = QueueInstanceFiles.workerPidsOf(started);
            const noteFile = newNoteFile();

            // Shorter than the 1.5-second drain, so it finishes in the drain.
            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 1_000 });
            await waitUntil(() => notesMatching(noteFile, isStartNote).length > 0, "the job has started", 15_000);

            process.kill(started.pid, "SIGKILL");

            await waitUntil(
                () => workerPids.every((pid) => RunningProcesses.isRunning(pid) === false),
                "both workers have stopped themselves",
                15_000
            );

            for (const workerPid of workerPids)
            {
                expect(workerLinesWith(app.composedRoot, workerPid, WORKER_PHRASES.supervisorGone)).toEqual([
                    expect.objectContaining({ level: "warn", context: expect.objectContaining({ connection: "database" }) }),
                ]);
                expect(workerLinesWith(app.composedRoot, workerPid, WORKER_PHRASES.stopped)).toEqual([
                    expect.objectContaining({ context: expect.objectContaining({ reason: "stopped" }) }),
                ]);
            }

            expect(notesMatching(noteFile, isSleepEndNote)).toEqual([expect.objectContaining({ aborted: false })]);
            expect(await jobRows()).toEqual([]);
            expect(await failedRowCount()).toBe(0);
            // The killed supervisor removed nothing: its files still name it
            // and its workers, which is how queue:status tells an unclean
            // exit, and how queue:stop finds what it left.
            expect(QueueInstanceFiles.lockPidOf(app.composedRoot)).toBe(started.pid);
            expect(QueueInstanceFiles.workerPidsOf(QueueInstanceFiles.requireStatusOf(app.composedRoot))).toEqual(workerPids);
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.stopped)).toEqual([]);
        }, CASE_TIMEOUT_MS);

        // A supervisor killed outright leaves its lock and a status naming
        // workers that were taking jobs. The next start must take the lock
        // over, and must not mistake that status for its own workers'.
        liveTest("queue:start after a supervisor was killed takes over the lock it left, and reports ready from its own supervisor's workers, never from the status the killed one left", async () =>
        {
            const app = await bootApp();
            const killed = await startWorkers(app, ["--workers=2"]);
            const killedWorkerPids = QueueInstanceFiles.workerPidsOf(killed);

            process.kill(killed.pid, "SIGKILL");
            await waitUntil(
                () => killedWorkerPids.every((pid) => RunningProcesses.isRunning(pid) === false),
                "the killed supervisor's workers have stopped themselves",
                15_000
            );

            expect(QueueInstanceFiles.lockPidOf(app.composedRoot)).toBe(killed.pid);
            expect(QueueInstanceFiles.requireStatusOf(app.composedRoot).workers.map((worker) => worker.state)).toEqual([
                WorkerSlotState.Running,
                WorkerSlotState.Running,
            ]);

            const run = await runCommand(app.composedRoot, ["queue:start", "--workers=1", "--connection=database"]);

            run.expectExitCode(0, showingCaptureLogOf(app.composedRoot));

            const started = QueueInstanceFiles.requireStatusOf(app.composedRoot);
            const workerPid = QueueInstanceFiles.workerPidIn(slotOf(started, 1));

            expect(started.pid).not.toBe(killed.pid);
            expect(run.standardOutput).toContain(`Queue workers running — supervisor pid ${started.pid}, 1 worker(s)`);
            expect(run.standardOutput).toContain(`Worker 1: pid ${workerPid}`);
            expect(started.workers).toEqual([expect.objectContaining({ slot: 1, state: WorkerSlotState.Running, restarts: 0 })]);
            expect(killedWorkerPids).not.toContain(workerPid);
            expect(RunningProcesses.isRunning(workerPid)).toBe(true);
            expect(QueueInstanceFiles.lockPidOf(app.composedRoot)).toBe(started.pid);
            expect(captureLinesWith(
                app.composedRoot,
                `The queue supervisor lock named pid ${killed.pid}, which is no longer running, so the supervisor before ` +
                "this one was killed or crashed. The lock is taken over."
            )).toHaveLength(1);
        }, CASE_TIMEOUT_MS);

        liveTest("a supervisor stopped with SIGSTOP is force-killed by queue:stop once its wait runs out, its fresh heartbeat vouching for its pid, and its workers are stopped with it", async () =>
        {
            const app = await bootApp();
            const started = await startWorkers(app, ["--workers=2"]);
            const workerPids = QueueInstanceFiles.workerPidsOf(started);

            process.kill(started.pid, "SIGSTOP");

            try
            {
                const stop = await runCommand(app.composedRoot, ["queue:stop", "--timeout=1500"]);
                const terminalText = `${stop.standardOutput}\n${stop.standardError}`;

                stop.expectExitCode(0, showingCaptureLogOf(app.composedRoot));
                expect(terminalText).toMatch(new RegExp(
                    `The supervisor \\(pid ${started.pid}\\) did not stop within the wait, so it was force-killed after \\d+ms\\.`,
                    "u"
                ));
                expect(terminalText).not.toContain("could not be stopped");
                expect(terminalText).not.toContain("survived");
                // Checked as queue:stop returns: it waits for what it stops.
                expect(RunningProcesses.isRunning(started.pid)).toBe(false);
                expect(workerPids.filter((pid) => RunningProcesses.isRunning(pid))).toEqual([]);
                expect(RunningProcesses.startedFrom(app.composedRoot)).toEqual([]);
                expect(existsSync(new QueuePidFile(app.composedRoot).path)).toBe(false);
                expect(existsSync(new QueueStatusFile(app.composedRoot).path)).toBe(false);
                // A stopped process never ran its SIGTERM handler: the
                // supervisor never began its own stop.
                expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.firstSignal)).toEqual([]);
            }
            finally
            {
                if (RunningProcesses.isRunning(started.pid))
                {
                    process.kill(started.pid, "SIGCONT");
                }
            }
        }, CASE_TIMEOUT_MS);
    });

    describe("signals sent to the supervisor", () =>
    {
        // One kill of a process group, or one Ctrl+C, can deliver a signal
        // more than once. Two SIGTERMs and a SIGINT are sent here at once:
        // the operating system may merge the two SIGTERMs into one
        // delivery, but never a SIGINT into a SIGTERM, so only the
        // supervisor's window can count them all as one.
        liveTest("signals within the duplicate-delivery window count as one, which drains; a later one is passed on to each worker, which stops its running job at once", async () =>
        {
            const app = await bootApp({ queueConfig: LONG_DRAIN_QUEUE_CONFIG });
            const started = await startWorkers(app, ["--workers=2"]);
            const workerPids = QueueInstanceFiles.workerPidsOf(started);
            const noteFile = newNoteFile();

            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 20_000 });
            await pushJob(app, "SleepJob", { noteFile: noteFile, sleepMs: 20_000 });
            await waitUntil(
                () => new Set(notesMatching(noteFile, isStartNote).map((note) => note.pid)).size === 2,
                "each worker is running one of the jobs",
                15_000
            );

            const firstSignalAtMs = Date.now();

            process.kill(started.pid, "SIGTERM");
            process.kill(started.pid, "SIGTERM");
            process.kill(started.pid, "SIGINT");

            await waitUntil(
                () => captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.firstSignal).length > 0,
                "the supervisor has acted on the first signal",
                5_000
            );
            // Timed from when its line was seen, which is after the
            // supervisor took the signal, so a supervisor slow to take it
            // cannot leave the window open.
            await waitPastTheDuplicateDeliveryWindow(Date.now());

            // The three deliveries were one signal: the supervisor drains,
            // and the jobs keep running.
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.firstSignal)).toHaveLength(1);
            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.repeatedSignal)).toEqual([]);
            expect(notesMatching(noteFile, isSleepEndNote)).toEqual([]);

            const secondSignalAtMs = Date.now();

            process.kill(started.pid, "SIGTERM");

            await waitUntilAllGone(started.pid, workerPids, 15_000);

            const sleepEnds = notesMatching(noteFile, isSleepEndNote);

            expect(sleepEnds).toHaveLength(2);

            for (const sleepEnd of sleepEnds)
            {
                expect(sleepEnd["aborted"]).toBe(true);
                // Stopped by the second signal, long before the ten-second
                // drain would have stopped it.
                expect(sleepEnd.at - secondSignalAtMs).toBeLessThan(2_000);
                expect(sleepEnd.at - firstSignalAtMs).toBeLessThan(LONG_DRAIN_TIMEOUT_MS / 2);
            }

            expect(captureLinesWith(app.composedRoot, SUPERVISOR_PHRASES.repeatedSignal)).toEqual([
                expect.stringContaining(`Received SIGTERM ${SUPERVISOR_PHRASES.repeatedSignal}`),
            ]);

            for (const workerPid of workerPids)
            {
                expect(workerLinesWith(app.composedRoot, workerPid, WORKER_PHRASES.stopping)).toHaveLength(1);
                expect(workerLinesWith(app.composedRoot, workerPid, WORKER_PHRASES.stoppingNow)).toHaveLength(1);
            }

            // Each job was put back unfinished, its attempt not counted.
            expect(await jobRows()).toEqual([
                expect.objectContaining({ reserved_by: null, attempts: 0 }),
                expect.objectContaining({ reserved_by: null, attempts: 0 }),
            ]);
            expect(existsSync(new QueuePidFile(app.composedRoot).path)).toBe(false);
            expect(existsSync(new QueueStatusFile(app.composedRoot).path)).toBe(false);
        }, CASE_TIMEOUT_MS);
    });

    describe("running without booting the app", () =>
    {
        // A supervisor that booted the app would hold its config, its
        // connections and its modules for nothing. One that looked bun up
        // on its PATH could start no worker under a service manager whose
        // PATH has none: here the PATH holds only a stand-in for bun that
        // notes each time it is run, so a lookup there would show.
        liveTest("started from main.ts, the supervisor never boots the app, starts each worker from its own entry with its own bun rather than one found on PATH, and flushes its last log lines before it exits", async () =>
        {
            const app = await bootApp({ overrides: { [BOOT_NOTES_MODULE]: overrideFile(BOOT_NOTES_MODULE) } });
            const binDirectory = await mkdtemp(joinPath(tmpdir(), "voltis-queue-supervisor-bin-"));
            const bunRunsFile = joinPath(binDirectory, "bun-runs.txt");

            try
            {
                writeFileSync(
                    joinPath(binDirectory, "bun"),
                    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${bunRunsFile}'\nexec '${process.execPath}' "$@"\n`,
                    { encoding: "utf-8", mode: 0o755 }
                );

                const start = await SubprocessApp.start(app.composedRoot, {
                    arguments: ["queue:start", "--workers=2", "--connection=database"],
                    env: { ...QueueLiveApp.CONSOLE_LOGGING, PATH: binDirectory },
                    readiness: { kind: "spawned" },
                });

                (await start.waitForFinishedRun(COMMAND_EXIT_TIMEOUT_MS)).expectExitCode(0, showingCaptureLogOf(app.composedRoot));
                // The stand-in ran once, when this case started queue:start:
                // neither queue:start, starting the supervisor, nor the
                // supervisor, starting its workers, looked bun up on PATH.
                expect(readFileSync(bunRunsFile, "utf-8")).toBe("main.ts queue:start --workers=2 --connection=database\n");
            }
            finally
            {
                await rm(binDirectory, { recursive: true, force: true });
            }

            const started = QueueInstanceFiles.requireStatusOf(app.composedRoot);
            const workerPids = QueueInstanceFiles.workerPidsOf(started);
            const entryPath = realpathSync(joinPath(app.composedRoot, "main.ts"));

            expect(withRealEntryPath(RunningProcesses.commandWordsOf(started.pid))).toEqual([
                process.execPath, entryPath, "queue:start", "--supervise", "--no-ansi", "--workers=2", "--connection=database",
            ]);

            for (const workerPid of workerPids)
            {
                expect(withRealEntryPath(RunningProcesses.commandWordsOf(workerPid))).toEqual([
                    process.execPath, entryPath, "queue:work", "--detached", "--no-ansi", "--connection=database",
                ]);
            }

            const bootingPids = bootNotesOf(app.composedRoot).map((note) => note.pid);

            expect(bootingPids).not.toContain(started.pid);
            expect(bootingPids.filter((pid) => workerPids.includes(pid)).sort()).toEqual([...workerPids].sort());
            expect(bootNotesOf(app.composedRoot).filter((note) => note.argv.includes("--supervise"))).toEqual([]);

            process.kill(started.pid, "SIGTERM");
            await waitUntilAllGone(started.pid, workerPids, 15_000);
            await waitUntil(
                () => existsSync(new QueuePidFile(app.composedRoot).path) === false,
                "the supervisor has removed its files",
                5_000
            );

            // Nothing boots, so nothing but the supervisor itself flushes its
            // logger before the entry exits; its last line is in the file.
            const captureLines = QueueInstanceFiles.captureLogTextOf(app.composedRoot).split("\n").filter((line) => line.trim() !== "");

            expect(captureLines.at(-1)).toContain(SUPERVISOR_PHRASES.stopped);
            expect(captureLinesWith(app.composedRoot, "Worker 1 stopped: it exited with code 0.")).toHaveLength(1);
            expect(captureLinesWith(app.composedRoot, "Worker 2 stopped: it exited with code 0.")).toHaveLength(1);
        }, CASE_TIMEOUT_MS);

        liveTest("started from the built bundle with --dist, the supervisor runs it without booting the app, and its workers run from the bundle too and take jobs", async () =>
        {
            const app = await bootApp({ overrides: { [BOOT_NOTES_MODULE]: overrideFile(BOOT_NOTES_MODULE) } });

            // A deploy's own `bun install` gives the bundle the framework to
            // resolve; a composed root has no node_modules of its own.
            mkdirSync(joinPath(app.composedRoot, "node_modules"), { recursive: true });
            symlinkSync(FRAMEWORK_PACKAGE_PATH, joinPath(app.composedRoot, "node_modules", "voltis"));
            (await runCommand(app.composedRoot, ["build", "--minify"])).expectExitCode(0, showingCaptureLogOf(app.composedRoot));

            const run = await runCommand(app.composedRoot, ["queue:start", "--dist", "--workers=2", "--connection=database"]);

            run.expectExitCode(0, showingCaptureLogOf(app.composedRoot));
            expect(run.standardOutput).toContain(`Entry: ${BUNDLE_ENTRY_PATH}`);

            const started = QueueInstanceFiles.requireStatusOf(app.composedRoot);
            const workerPids = QueueInstanceFiles.workerPidsOf(started);
            const bundlePath = realpathSync(joinPath(app.composedRoot, BUNDLE_ENTRY_PATH));

            expect(withRealEntryPath(RunningProcesses.commandWordsOf(started.pid))).toEqual([
                process.execPath, bundlePath, "queue:start", "--supervise", "--no-ansi", "--workers=2", "--connection=database",
            ]);

            for (const workerPid of workerPids)
            {
                expect(withRealEntryPath(RunningProcesses.commandWordsOf(workerPid))).toEqual([
                    process.execPath, bundlePath, "queue:work", "--detached", "--no-ansi", "--connection=database",
                ]);
            }

            const bootingPids = bootNotesOf(app.composedRoot).map((note) => note.pid);

            expect(bootingPids).not.toContain(started.pid);
            expect(bootingPids.filter((pid) => workerPids.includes(pid)).sort()).toEqual([...workerPids].sort());

            const noteFile = newNoteFile();

            await pushJob(app, "NoteJob", { noteFile: noteFile, label: "from the bundle" });
            await waitUntil(() => QueueLiveApp.notesIn(noteFile).length > 0, "a bundle worker has run the job", 15_000);

            const bundleNotes = QueueLiveApp.notesIn(noteFile);

            expect(bundleNotes).toHaveLength(1);
            expect(workerPids).toContain(bundleNotes[0]?.pid);

            process.kill(started.pid, "SIGTERM");
            await waitUntilAllGone(started.pid, workerPids, 15_000);
            await waitUntil(
                () => existsSync(new QueuePidFile(app.composedRoot).path) === false,
                "the supervisor has removed its files",
                5_000
            );

            const captureLines = QueueInstanceFiles.captureLogTextOf(app.composedRoot).split("\n").filter((line) => line.trim() !== "");

            expect(captureLines.at(-1)).toContain(SUPERVISOR_PHRASES.stopped);
        }, CASE_TIMEOUT_MS);
    });
});
