import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import { QueueSupervisor } from "@voltis/modules/Queue/Supervisor/QueueSupervisor";
import { RestartPolicy } from "@voltis/modules/Queue/Supervisor/RestartPolicy";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import type { QueueStatusSnapshot, WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import type { SpawnedWorkerProcess, WorkerSpawnOptions } from "@voltis/modules/Queue/Supervisor/WorkerSpawner";
import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ProcessTerminationListeners } from "@voltis/modules/Testing/Internal/Process/ProcessTerminationListeners";
import type { TerminationListenerSnapshot, TerminationSignalName } from "@voltis/modules/Testing/Internal/Process/ProcessTerminationListeners";
import { ScriptedProcessSignaller } from "@voltis/modules/Testing/Internal/Process/ScriptedProcessSignaller";
import type { FakeWorkerProcess } from "@voltis/modules/Testing/Internal/Queue/FakeWorkerSpawner";
import { FakeWorkerSpawner } from "@voltis/modules/Testing/Internal/Queue/FakeWorkerSpawner";
import { TestQueueSnapshots } from "@voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";

/**
 * The queue supervisor `queue:start` runs, run in-process: it keeps N
 * `queue:work` workers running, records them in `queue.pid` and
 * `queue.status.json`, and stops them on SIGTERM or SIGINT.
 *
 * Why each rule matters:
 * - Starting is all or nothing, so a deploy that cannot boot fails at
 *   `queue:start` rather than leaving part of a queue running. A worker
 *   that cannot be spawned, or that exits before its first ready report,
 *   fails the start, and nothing it started is left behind.
 * - After the start a slot is never abandoned: a planned recycle is
 *   replaced at once, and a crash after a backoff, so a database outage
 *   is retried once a minute rather than in a tight loop.
 * - The status file is how `queue:start`, `queue:status`, `queue:stop`
 *   and `queue:restart` see the workers, so what it records (each slot's
 *   state and pid, the stop budget, a fresh heartbeat) is what lets them
 *   act, and a file left behind when nothing runs would mislead them. A
 *   worker that survives even SIGKILL keeps the files, so `queue:stop`
 *   can try it again.
 * - One Ctrl+C or one `kill` of the process group can deliver a signal
 *   more than once, so copies inside the duplicate window count as one;
 *   a later signal stops each worker's running job at once.
 *
 * Nothing real is spawned or signalled: workers come from a
 * `FakeWorkerSpawner`, whose workers the cases make report ready and
 * exit, and the lock's liveness check goes through a
 * `ScriptedProcessSignaller`. Each case runs in a temporary directory,
 * its base path. Signals are delivered with `process.emit()`, which calls
 * the listeners `process.on()` bound, and only once the process holds no
 * SIGTERM or SIGINT listener but the supervisor's own, so no other
 * suite's handler can run. Timers are faked, so a restart backoff, a stop
 * budget and the heartbeat pass without waiting; `performance.now()`,
 * which the duplicate window and the restart policy read, moves with
 * them. The framework clock is frozen and moved in step with the timers,
 * so every time the status file records is exact. Every case ends with
 * `run()` settled, so its signal listeners are detached; the teardown
 * settles any run a failing case left, and fails loud if it cannot.
 *
 * `RestartPolicy`, `WorkerMessageProtocol`, `QueueStatusFile` and
 * `WorkerReporter` on their own, the control commands, and the
 * supervisor as a real process are covered by their own suites.
 */

type LoggedLine = readonly [levelName: string, message: string];

/**
 * Copies of one signal arriving this close together count as one:
 * `QueueSupervisor.DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS`, which is private.
 */
const DUPLICATE_SIGNAL_WINDOW_MS = 500;

/**
 * How much of a message it cannot read the supervisor logs:
 * `QueueSupervisor.MAXIMUM_LOGGED_MESSAGE_CODE_POINTS`, which is private.
 */
const LOGGED_MESSAGE_CODE_POINTS = 500;

const FIRST_WORKER_PID = 61_000;

/** A pid for another supervisor's lock, never this process's. */
const OTHER_SUPERVISOR_PID = 4_190_001;

const STARTED_AT = Instant.fromIso("2026-11-12T10:00:00.000Z");

const STARTED_AT_ISO = "2026-11-12T10:00:00.000Z";

/** One worker, every queue, no limits: what `queue:start` passes when nothing is named. */
const NO_LIMITS: QueueStartOptions = {
    workers: 1,
    connection: null,
    queues: null,
    maxJobs: null,
    maxSeconds: null,
};

/** The stop budget a worker reports in the cases where its value does not matter. */
const REPORTED_STOP_BUDGET_MS = 4_000;

const UNREADABLE_MESSAGE_WARNING =
    "Worker 1 sent a message the supervisor does not understand, so it was ignored. A worker " +
    "reports { type: \"ready\", stopBudgetMs } once it is taking jobs, with a stop budget in whole " +
    `milliseconds from 1 to ${WorkerStopBudget.MAXIMUM_MS}; a worker from another version of Voltis ` +
    "may send something else. If this was its ready report, the worker stays 'starting', so the " +
    "supervisor never counts it as taking jobs, and queue:start fails once its readiness wait runs out.";

const STATUS_WRITE_FAILURE_WARNING =
    "The queue supervisor could not write its status file, so the file no longer shows the workers' " +
    "current state. The supervisor and its workers keep running. Until a write succeeds, queue:status " +
    "shows the last state written, queue:start cannot see its workers become ready, and once the " +
    "heartbeat is stale, queue:stop cannot vouch for the supervisor's pid, so it will not force-kill it. " +
    "Check that the storage/framework directory is writable and that the disk has space. Further failures " +
    "are logged at debug until a write succeeds.";

const FAILED_START_LINE = "The queue supervisor stopped, because a worker failed before it was ready.";

/**
 * A status file that records every snapshot it wrote, and how many writes
 * were asked of it, failed ones included, so a case can pin each write
 * the supervisor made, not only the last one left on disk.
 */
class RecordingStatusFile extends QueueStatusFile
{
    public readonly writtenSnapshots: QueueStatusSnapshot[] = [];
    public writeAttemptCount: number = 0;

    public get lastWritten(): QueueStatusSnapshot
    {
        const lastSnapshot = this.writtenSnapshots.at(-1);

        if (lastSnapshot === undefined)
        {
            throw new Error("The supervisor has written no status yet.");
        }

        return lastSnapshot;
    }

    public override write(snapshot: QueueStatusSnapshot): void
    {
        this.writeAttemptCount += 1;
        super.write(snapshot);
        this.writtenSnapshots.push(snapshot);
    }
}

/**
 * A spawner whose workers with a pid in `unsignallablePids` refuse every
 * signal, as a worker the supervisor may not signal (EPERM) does; the
 * others answer signals as the fake's reaction says.
 */
class UnsignallableWorkerSpawner extends FakeWorkerSpawner
{
    public readonly refusedSignals: Array<{ readonly pid: number; readonly signalName: "SIGTERM" | "SIGKILL" }> = [];

    public constructor(firstPid: number, private readonly unsignallablePids: ReadonlySet<number>)
    {
        super(firstPid);
    }

    public override spawn(options: WorkerSpawnOptions): SpawnedWorkerProcess
    {
        const handle = super.spawn(options);

        if (this.unsignallablePids.has(handle.pid) === false)
        {
            return handle;
        }

        return {
            pid: handle.pid,
            exited: handle.exited,
            signal: (signalName) =>
            {
                this.refusedSignals.push({ pid: handle.pid, signalName: signalName });

                throw new Error(`kill EPERM: operation not permitted, pid ${handle.pid}`);
            },
        };
    }
}

/** One supervisor under test, its collaborators, and what `run()` bound and returned. */
type SupervisorRun = {
    readonly basePath: string;
    readonly supervisor: QueueSupervisor;
    readonly spawner: FakeWorkerSpawner;
    readonly signaller: ScriptedProcessSignaller;
    readonly statusFile: RecordingStatusFile;
    readonly pidFile: QueuePidFile;

    /**
     * What `run()` returned: every case awaits it, so a rejection is
     * never left unobserved.
     */
    readonly exitCode: Promise<number>;

    /**
     * The SIGTERM and SIGINT listeners `run()` bound, empty when it
     * returned before binding them.
     */
    readonly listeners: TerminationListenerSnapshot;

    readonly hasSettled: () => boolean;
};

type SupervisorSetUp = {
    readonly basePath?: string;
    readonly entryPath?: string;
    readonly startOptions?: Partial<QueueStartOptions>;
    readonly spawner?: FakeWorkerSpawner;
    readonly signaller?: ScriptedProcessSignaller;
};

const temporaryBasePaths: string[] = [];
const supervisorRuns: SupervisorRun[] = [];
let capturedLogs: CapturingTransport;
let restoreLogger: () => void = () => {};
let listenersBeforeCase: TerminationListenerSnapshot = ProcessTerminationListeners.none();

function temporaryBasePath(): string
{
    const basePath = mkdtempSync(joinPath(tmpdir(), "voltis-queue-supervisor-"));

    temporaryBasePaths.push(basePath);

    return basePath;
}

/**
 * Builds a supervisor over fakes in a temporary base path and calls
 * `run()`, which claims the lock, writes the first status, binds the
 * signals and starts every slot's worker before it first waits, so all
 * of that has happened when this returns.
 */
function startSupervisor(setUp: SupervisorSetUp = {}): SupervisorRun
{
    const basePath = setUp.basePath ?? temporaryBasePath();
    const spawner = setUp.spawner ?? new FakeWorkerSpawner(FIRST_WORKER_PID);
    const signaller = setUp.signaller ?? new ScriptedProcessSignaller();
    const statusFile = new RecordingStatusFile(basePath);
    const pidFile = new QueuePidFile(basePath);
    const supervisor = new QueueSupervisor({
        basePath: basePath,
        entryPath: setUp.entryPath ?? joinPath(basePath, "main.ts"),
        startOptions: { ...NO_LIMITS, ...setUp.startOptions },
        pidFile: pidFile,
        statusFile: statusFile,
        signaller: signaller,
        spawner: spawner,
    });
    let hasSettled = false;
    const { result: exitCode, listeners } = ProcessTerminationListeners.boundBy(() => supervisor.run());
    const markSettled = (): void =>
    {
        hasSettled = true;
    };

    void exitCode.then(markSettled, markSettled);

    const run: SupervisorRun = {
        basePath: basePath,
        supervisor: supervisor,
        spawner: spawner,
        signaller: signaller,
        statusFile: statusFile,
        pidFile: pidFile,
        exitCode: exitCode,
        listeners: listeners,
        hasSettled: () => hasSettled,
    };

    supervisorRuns.push(run);

    return run;
}

/**
 * Delivers `signalName` as the process would, through `process.emit()`,
 * once the process holds no listener for it but `run`'s.
 */
function deliverSignal(run: SupervisorRun, signalName: TerminationSignalName): void
{
    ProcessTerminationListeners.deliver(signalName, run.listeners, "the supervisor under test");
}

/**
 * Lets every promise job and pending immediate run. `setImmediate` is
 * not faked, so this never waits on a fake timer.
 */
async function nextEventLoopTurn(): Promise<void>
{
    await new Promise<void>((resolve) =>
    {
        setImmediate(resolve);
    });
}

/**
 * Moves the framework clock and the fake timers forward together, then
 * lets what the timers started run. A timer firing inside the window
 * stamps the window's end, so each case advances to the moment it pins.
 */
async function advanceTime(milliseconds: number): Promise<void>
{
    Clock.bind(new FrozenClock(Clock.now().plus(Duration.ofMilliseconds(milliseconds))));
    jest.advanceTimersByTime(milliseconds);
    await nextEventLoopTurn();
}

/** The framework clock's start, plus `milliseconds`, as the supervisor writes a time. */
function isoAfterStart(milliseconds: number): string
{
    return TestQueueSnapshots.isoAt(STARTED_AT.toEpochMilliseconds() + milliseconds);
}

function currentStatus(run: SupervisorRun): QueueStatusSnapshot
{
    const statusReading = run.statusFile.read();

    if (statusReading.outcome !== "read")
    {
        throw new Error(`No readable status file at ${run.statusFile.path}: ${Bun.inspect(statusReading)}.`);
    }

    return statusReading.snapshot;
}

function slotOf(snapshot: QueueStatusSnapshot, slotNumber: number): WorkerSlotSnapshot
{
    const slot = snapshot.workers[slotNumber - 1];

    if (slot === undefined)
    {
        throw new Error(`The snapshot has no slot ${slotNumber}.`);
    }

    return slot;
}

function workerAt(run: SupervisorRun, spawnIndex: number): FakeWorkerProcess
{
    const worker = run.spawner.spawned[spawnIndex];

    if (worker === undefined)
    {
        throw new Error(`The supervisor has spawned no worker at index ${spawnIndex}.`);
    }

    return worker;
}

/** Whether neither instance file is on disk. */
function instanceFilesAreGone(run: SupervisorRun): boolean
{
    return existsSync(run.statusFile.path) === false && existsSync(run.pidFile.path) === false;
}

/**
 * Makes every status write fail, as a read-only or full disk does: a
 * directory sits where the write puts its temporary file before the
 * rename, so the write throws EISDIR.
 */
function blockStatusWrites(basePath: string): void
{
    mkdirSync(`${new QueueStatusFile(basePath).path}.tmp`, { recursive: true });
}

function unblockStatusWrites(basePath: string): void
{
    rmSync(`${new QueueStatusFile(basePath).path}.tmp`, { recursive: true, force: true });
}

async function queueLines(): Promise<readonly LoggedLine[]>
{
    const records = await recordsCapturedOnChannel(capturedLogs, "Queue");

    return records.map((record): LoggedLine => [record.levelName, record.message]);
}

/**
 * The Queue channel's records whose message starts with
 * `messageStart`, in the order logged.
 */
async function queueRecordsStartingWith(messageStart: string): Promise<readonly LogRecord[]>
{
    const records = await recordsCapturedOnChannel(capturedLogs, "Queue");

    return records.filter((record) => record.message.startsWith(messageStart));
}

/**
 * Stops a run a failing case left running: its SIGTERM listener starts a
 * stop if none has begun, and each fake worker still running is ended,
 * which settles every stop wait without advancing the fake timers.
 */
async function settleAbandonedRun(run: SupervisorRun): Promise<void>
{
    for (const terminationListener of run.listeners.SIGTERM)
    {
        terminationListener();
    }

    for (let turn = 0; turn < 20 && run.hasSettled() === false; turn += 1)
    {
        for (const worker of run.spawner.running)
        {
            worker.exitWith({ code: null, signal: "SIGKILL" });
        }

        await nextEventLoopTurn();
    }
}

beforeEach(() =>
{
    listenersBeforeCase = ProcessTerminationListeners.current();
    jest.useFakeTimers();
    Clock.bind(new FrozenClock(STARTED_AT));

    const capturing = installCapturingLogger();

    capturedLogs = capturing.transport;
    restoreLogger = capturing.restore;
    getGlobalLogger().setLevel(LogLevel.DEBUG);
});

afterEach(async () =>
{
    const unsettledRuns: SupervisorRun[] = [];

    for (const run of supervisorRuns.splice(0))
    {
        if (run.hasSettled() === false)
        {
            await settleAbandonedRun(run);
        }

        if (run.hasSettled() === false)
        {
            unsettledRuns.push(run);
        }
    }

    // A run that could not be settled must still not leave a listener
    // behind for the next suite.
    ProcessTerminationListeners.removeBoundSince(listenersBeforeCase);

    jest.useRealTimers();
    Clock.bind(new SystemClock());
    restoreLogger();

    for (const basePath of temporaryBasePaths.splice(0))
    {
        rmSync(basePath, { recursive: true, force: true });
    }

    if (unsettledRuns.length > 0)
    {
        throw new Error(
            `${unsettledRuns.length} supervisor run(s) did not settle after their workers were ended: ` +
            unsettledRuns.map((run) => run.basePath).join(", ")
        );
    }
});

describe("QueueSupervisor, run in-process over faked workers", () =>
{
    describe("starting its workers", () =>
    {
        test("it takes the lock with its own pid, writes a first status with every slot starting, then a status naming each worker as it starts", async () =>
        {
            const run = startSupervisor({ startOptions: { workers: 2 } });
            const firstWorker = workerAt(run, 0);
            const secondWorker = workerAt(run, 1);

            expect(run.pidFile.read()).toBe(process.pid);
            // The first status is written before any worker starts, then again as each one does.
            expect(run.statusFile.writtenSnapshots.map((snapshot) => snapshot.workers.map((slot) => slot.pid))).toEqual([
                [null, null],
                [firstWorker.pid, null],
                [firstWorker.pid, secondWorker.pid],
            ]);
            expect(currentStatus(run)).toEqual({
                pid: process.pid,
                startedAt: STARTED_AT_ISO,
                heartbeatAt: STARTED_AT_ISO,
                entry: joinPath(run.basePath, "main.ts"),
                stopBudgetMs: WorkerStopBudget.FALLBACK_MS + ProcessTerminator.FORCED_KILL_WAIT_MS,
                startOptions: { ...NO_LIMITS, workers: 2 },
                workers: [
                    { slot: 1, pid: firstWorker.pid, state: WorkerSlotState.Starting, restarts: 0, restartsAt: null, lastExit: null },
                    { slot: 2, pid: secondWorker.pid, state: WorkerSlotState.Starting, restarts: 0, restartsAt: null, lastExit: null },
                ],
            });

            const startingRecords = await queueRecordsStartingWith("The queue supervisor is starting");

            expect(startingRecords.map((record) => [record.levelName, record.message, record.context])).toEqual([
                ["INFO", "The queue supervisor is starting 2 worker(s).", { supervisor: process.pid, entry: joinPath(run.basePath, "main.ts") }],
            ]);
            expect((await queueRecordsStartingWith("Worker 2 was started.")).map((record) => record.context)).toEqual([
                { pid: secondWorker.pid },
            ]);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("each worker is started as the bun binary running the supervisor's own entry with queue:work --detached --no-ansi and the start's flags, in the app's directory", async () =>
        {
            const basePath = temporaryBasePath();
            // An entry path with a space and an emoji stays one argument: no shell splits it.
            const entryPath = joinPath(basePath, "release 🙂", "main.ts");
            const startOptions: QueueStartOptions = {
                workers: 1,
                connection: "reports",
                queues: "documents,default",
                maxJobs: 50,
                maxSeconds: 3_600,
            };
            const run = startSupervisor({ basePath: basePath, entryPath: entryPath, startOptions: startOptions });
            const expectedArgumentVector = [
                process.execPath,
                entryPath,
                "queue:work",
                "--detached",
                "--no-ansi",
                "--connection=reports",
                "--queue=documents,default",
                "--max-jobs=50",
                "--max-seconds=3600",
            ];

            expect(workerAt(run, 0).spawnOptions.argumentVector).toEqual(expectedArgumentVector);
            expect(workerAt(run, 0).spawnOptions.workingDirectory).toBe(basePath);
            // queue:restart starts the same again from what the status file recorded.
            expect(currentStatus(run).entry).toBe(entryPath);
            expect(currentStatus(run).startOptions).toEqual(startOptions);

            // A replacement is started exactly as its predecessor was.
            workerAt(run, 0).reportReady(REPORTED_STOP_BUDGET_MS);
            workerAt(run, 0).exitWith({ code: 0, signal: null });

            expect(workerAt(run, 1).spawnOptions.argumentVector).toEqual(expectedArgumentVector);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        describe("workerFlagsOf(), the queue:work flags each worker is given", () =>
        {
            test("passes nothing when queue:start named nothing, so a worker serves the default connection and every queue without limits", () =>
            {
                expect(QueueSupervisor.workerFlagsOf(NO_LIMITS)).toEqual([]);
            });

            const singleOptionCases: ReadonlyArray<{ readonly option: string; readonly startOptions: Partial<QueueStartOptions>; readonly flag: string }> = [
                { option: "connection", startOptions: { connection: "reports" }, flag: "--connection=reports" },
                { option: "queues", startOptions: { queues: "documents,default" }, flag: "--queue=documents,default" },
                { option: "maxJobs", startOptions: { maxJobs: 50 }, flag: "--max-jobs=50" },
                { option: "maxSeconds", startOptions: { maxSeconds: 3_600 }, flag: "--max-seconds=3600" },
            ];

            for (const singleOption of singleOptionCases)
            {
                test(`passes ${singleOption.flag} for ${singleOption.option} alone, and nothing for the options left null`, () =>
                {
                    expect(QueueSupervisor.workerFlagsOf({ ...NO_LIMITS, ...singleOption.startOptions })).toEqual([singleOption.flag]);
                });
            }

            test("passes every option given, in the order connection, queue, max jobs, max seconds", () =>
            {
                expect(QueueSupervisor.workerFlagsOf({
                    workers: 3,
                    connection: "reports",
                    queues: "documents",
                    maxJobs: 1,
                    maxSeconds: 1,
                })).toEqual(["--connection=reports", "--queue=documents", "--max-jobs=1", "--max-seconds=1"]);
            });

            test("a value holding another flag's text stays inside its own argument, so it can never pass a second flag", () =>
            {
                expect(QueueSupervisor.workerFlagsOf({ ...NO_LIMITS, connection: "reports --queue=payments", queues: "a b" })).toEqual([
                    "--connection=reports --queue=payments",
                    "--queue=a b",
                ]);
            });

            test("the largest limits queue:start accepts are written as plain digits, never in exponent form a worker would refuse", () =>
            {
                expect(QueueSupervisor.workerFlagsOf({ ...NO_LIMITS, maxJobs: Number.MAX_SAFE_INTEGER, maxSeconds: 2_147_483 })).toEqual([
                    "--max-jobs=9007199254740991",
                    "--max-seconds=2147483",
                ]);
            });
        });

        test("a spawn that throws for the first slot fails the start: no later slot is started, and the supervisor exits 1 with its files removed", async () =>
        {
            const spawner = new FakeWorkerSpawner(FIRST_WORKER_PID).failNextSpawn(
                new Error("ENOENT: no such file or directory, posix_spawn '/missing/bun'")
            );
            const run = startSupervisor({ spawner: spawner, startOptions: { workers: 3 } });

            expect(await run.exitCode).toBe(1);
            // Slots 2 and 3 were never tried: the failed spawn began the stop while run() was still starting slots.
            expect(spawner.spawnAttemptCount).toBe(1);
            expect(spawner.spawned).toEqual([]);
            expect(run.statusFile.lastWritten.workers.map((slot) => [slot.state, slot.pid, slot.lastExit])).toEqual([
                [WorkerSlotState.Stopped, null, { code: null, signal: null, at: STARTED_AT_ISO }],
                [WorkerSlotState.Stopped, null, null],
                [WorkerSlotState.Stopped, null, null],
            ]);
            expect(instanceFilesAreGone(run)).toBe(true);
            // Regression: with no worker running, the capture still said
            // "Stopping 0 queue worker(s).", a step that stopped nothing.
            expect(await queueLines()).toEqual([
                ["INFO", "The queue supervisor is starting 3 worker(s)."],
                ["ERROR", "Worker 1 could not be started."],
                [
                    "ERROR",
                    "Worker 1 could not be started before it was ready, so the queue workers could not start, and the other " +
                    "workers are stopped.",
                ],
                ["ERROR", FAILED_START_LINE],
            ]);
            expect((await queueRecordsStartingWith("Worker 1 could not be started.")).map((record) => record.context)).toEqual([
                { reason: "ENOENT: no such file or directory, posix_spawn '/missing/bun'" },
            ]);
        });

        const exitsBeforeReady: ReadonlyArray<{ readonly exit: { readonly code: number | null; readonly signal: string | null }; readonly described: string }> = [
            { exit: { code: 1, signal: null }, described: "exited with code 1" },
            // An exit 0 is a planned recycle only after a ready report: before one, it is a failed start.
            { exit: { code: 0, signal: null }, described: "exited with code 0" },
            { exit: { code: null, signal: "SIGKILL" }, described: "was ended by SIGKILL" },
        ];

        for (const exitBeforeReady of exitsBeforeReady)
        {
            test(`a worker that ${exitBeforeReady.described} before its first ready report fails the start: the other worker is sent SIGTERM, the files are removed once it exits, and the supervisor exits 1`, async () =>
            {
                const run = startSupervisor({ startOptions: { workers: 2 } });
                const failingWorker = workerAt(run, 0);
                const readyWorker = workerAt(run, 1);

                readyWorker.reportReady(5_000);
                failingWorker.exitWith(exitBeforeReady.exit);

                expect(readyWorker.signalsReceived).toEqual(["SIGTERM"]);
                expect(await run.exitCode).toBe(1);
                // The failed slot is not restarted.
                expect(run.spawner.spawnAttemptCount).toBe(2);
                expect(instanceFilesAreGone(run)).toBe(true);

                const failureRecords = await queueRecordsStartingWith(`Worker 1 ${exitBeforeReady.described} before it was ready`);

                expect(failureRecords.map((record) => [record.levelName, record.message, record.context])).toEqual([
                    [
                        "ERROR",
                        `Worker 1 ${exitBeforeReady.described} before it was ready, so the queue workers could not start, and ` +
                        "the other workers are stopped.",
                        { pid: failingWorker.pid, ...exitBeforeReady.exit },
                    ],
                ]);
                expect((await queueLines()).slice(-3)).toEqual([
                    ["INFO", "Worker 2 stopped: it exited with code 0."],
                    ["INFO", "Stopping 1 queue worker(s)."],
                    ["ERROR", FAILED_START_LINE],
                ]);
            });
        }

        test("a worker that survives even SIGKILL keeps both files, its pid in a last status written as the supervisor gives up, and the supervisor exits 1", async () =>
        {
            const spawner = new FakeWorkerSpawner(FIRST_WORKER_PID);

            spawner.signalReaction = "survives-everything";

            const run = startSupervisor({ spawner: spawner, startOptions: { workers: 2 } });
            const stuckWorker = workerAt(run, 0);
            const failingWorker = workerAt(run, 1);

            stuckWorker.reportReady(100);
            failingWorker.exitWith({ code: 1, signal: null });

            expect(stuckWorker.signalsReceived).toEqual(["SIGTERM"]);

            await advanceTime(99);

            expect(stuckWorker.signalsReceived).toEqual(["SIGTERM"]);

            await advanceTime(1);

            expect(stuckWorker.signalsReceived).toEqual(["SIGTERM", "SIGKILL"]);

            await advanceTime(ProcessTerminator.FORCED_KILL_WAIT_MS - 1);

            // The supervisor waits out the whole kill wait before it gives up on the worker.
            expect(run.hasSettled()).toBe(false);

            await advanceTime(1);

            expect(await run.exitCode).toBe(1);
            // queue:stop finds the supervisor gone and the worker still recorded, so it tries the worker again.
            expect(run.pidFile.read()).toBe(process.pid);
            expect(currentStatus(run).workers).toEqual([
                { slot: 1, pid: stuckWorker.pid, state: WorkerSlotState.Stopping, restarts: 0, restartsAt: null, lastExit: null },
                {
                    slot: 2,
                    pid: null,
                    state: WorkerSlotState.Stopped,
                    restarts: 0,
                    restartsAt: null,
                    lastExit: { code: 1, signal: null, at: STARTED_AT_ISO },
                },
            ]);
            // Written as it gave up, so queue:stop sees a fresh heartbeat vouching for the pid it records.
            expect(currentStatus(run).heartbeatAt).toBe(isoAfterStart(100 + ProcessTerminator.FORCED_KILL_WAIT_MS));

            const survivorRecords = await queueRecordsStartingWith("The queue supervisor stopped");

            expect(survivorRecords.map((record) => [record.levelName, record.message, record.context])).toEqual([
                [
                    "ERROR",
                    "The queue supervisor stopped, but 1 worker(s) did not exit even after SIGKILL. Its files are kept, so " +
                    "queue:status still shows them, and queue:stop tries them again.",
                    { pids: [stuckWorker.pid] },
                ],
            ]);
            expect((await queueRecordsStartingWith("Worker 1 did not stop")).map((record) => [record.levelName, record.message, record.context])).toEqual([
                ["WARN", "Worker 1 did not stop within 100 ms, so it is killed.", { pid: stuckWorker.pid }],
            ]);

            // The kept file is the supervisor's last word: the worker's exit, heard later, changes nothing in it.
            const keptStatusText = readFileSync(run.statusFile.path, "utf-8");
            const writeAttemptsBeforeTheLateExit = run.statusFile.writeAttemptCount;

            await advanceTime(1_000);
            stuckWorker.exitWith({ code: null, signal: "SIGKILL" });

            expect(readFileSync(run.statusFile.path, "utf-8")).toBe(keptStatusText);
            expect(run.statusFile.writeAttemptCount).toBe(writeAttemptsBeforeTheLateExit);
        });
    });

    describe("readiness", () =>
    {
        test("a ready report moves its slot to running, and 'Every queue worker is taking jobs.' is logged once, when the last slot first reports", async () =>
        {
            const run = startSupervisor({ startOptions: { workers: 2 } });
            const firstWorker = workerAt(run, 0);

            firstWorker.reportReady(REPORTED_STOP_BUDGET_MS);

            expect(currentStatus(run).workers.map((slot) => [slot.state, slot.pid])).toEqual([
                [WorkerSlotState.Running, firstWorker.pid],
                [WorkerSlotState.Starting, workerAt(run, 1).pid],
            ]);
            expect((await queueRecordsStartingWith("Worker 1 is taking jobs.")).map((record) => [record.levelName, record.context])).toEqual([
                ["INFO", { pid: firstWorker.pid }],
            ]);

            workerAt(run, 1).reportReady(REPORTED_STOP_BUDGET_MS);

            expect(currentStatus(run).workers.map((slot) => slot.state)).toEqual([WorkerSlotState.Running, WorkerSlotState.Running]);

            // A slot that recycles and reports again does not make every worker newly ready.
            firstWorker.exitWith({ code: 0, signal: null });
            workerAt(run, 2).reportReady(REPORTED_STOP_BUDGET_MS);

            const readinessLines = (await queueLines()).filter((line) => line[1].includes("taking jobs"));

            expect(readinessLines).toEqual([
                ["INFO", "Worker 1 is taking jobs."],
                ["INFO", "Worker 2 is taking jobs."],
                ["INFO", "Every queue worker is taking jobs."],
                ["INFO", "Worker 1 is taking jobs."],
            ]);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("a second ready report from a running worker, and a report from a worker its slot has replaced, change nothing", async () =>
        {
            const run = startSupervisor();
            const firstWorker = workerAt(run, 0);

            firstWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            firstWorker.reportReady(9_000);

            // The first report's budget stands: the second was ignored.
            expect(currentStatus(run).stopBudgetMs).toBe(REPORTED_STOP_BUDGET_MS + ProcessTerminator.FORCED_KILL_WAIT_MS);

            firstWorker.exitWith({ code: 0, signal: null });

            const replacement = workerAt(run, 1);

            // The replaced worker's report, arriving after its exit, is not the replacement's.
            firstWorker.reportReady(REPORTED_STOP_BUDGET_MS);

            expect(slotOf(currentStatus(run), 1)).toMatchObject({ pid: replacement.pid, state: WorkerSlotState.Starting });
            expect((await queueLines()).filter((line) => line[1] === "Worker 1 is taking jobs.")).toHaveLength(1);
            expect(await queueRecordsStartingWith("Worker 1 sent a message")).toEqual([]);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("a message the supervisor cannot read is ignored and logged with the worker's pid and the message as JSON, and the slot stays starting until a real ready report", async () =>
        {
            const run = startSupervisor();
            const worker = workerAt(run, 0);
            const unreadableMessages: ReadonlyArray<{ readonly message: unknown; readonly logged: string }> = [
                { message: { type: "ready", stopBudgetMs: 0 }, logged: "{\"type\":\"ready\",\"stopBudgetMs\":0}" },
                { message: { type: "ready", stopBudgetMs: -1 }, logged: "{\"type\":\"ready\",\"stopBudgetMs\":-1}" },
                { message: { type: "ready", stopBudgetMs: 1.5 }, logged: "{\"type\":\"ready\",\"stopBudgetMs\":1.5}" },
                {
                    message: { type: "ready", stopBudgetMs: WorkerStopBudget.MAXIMUM_MS + 1 },
                    logged: `{"type":"ready","stopBudgetMs":${WorkerStopBudget.MAXIMUM_MS + 1}}`,
                },
                { message: { type: "ready", stopBudgetMs: "65000" }, logged: "{\"type\":\"ready\",\"stopBudgetMs\":\"65000\"}" },
                { message: { type: "ready" }, logged: "{\"type\":\"ready\"}" },
                { message: { type: "progress", stopBudgetMs: 65_000 }, logged: "{\"type\":\"progress\",\"stopBudgetMs\":65000}" },
                { message: "ready", logged: "\"ready\"" },
                { message: null, logged: "null" },
                { message: [], logged: "[]" },
                { message: undefined, logged: "undefined" },
            ];

            for (const unreadable of unreadableMessages)
            {
                worker.send(unreadable.message);
            }

            expect(slotOf(currentStatus(run), 1).state).toBe(WorkerSlotState.Starting);

            const warnings = await queueRecordsStartingWith("Worker 1 sent a message");

            expect(warnings.map((record) => record.levelName)).toEqual(unreadableMessages.map(() => "WARN"));
            expect(warnings.map((record) => record.message)).toEqual(unreadableMessages.map(() => UNREADABLE_MESSAGE_WARNING));
            expect(warnings.map((record) => record.context)).toEqual(
                unreadableMessages.map((unreadable) => ({ pid: worker.pid, message: unreadable.logged }))
            );

            worker.reportReady(REPORTED_STOP_BUDGET_MS);

            expect(slotOf(currentStatus(run), 1).state).toBe(WorkerSlotState.Running);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("an unreadable message comes from another process, so its control characters are removed from the line, and a lone surrogate arrives escaped", async () =>
        {
            const run = startSupervisor();
            const worker = workerAt(run, 0);

            // JSON escapes ESC (a C0 control) itself; DEL and the single-byte C1 CSI pass JSON as they are, so the sanitiser removes them.
            worker.send({ type: "ready", note: "a\x1b[31mred\x7f\x9b2J" });
            worker.send({ type: "ready", note: "half \uD83D of an emoji" });

            const loggedMessages = (await queueRecordsStartingWith("Worker 1 sent a message")).map(
                (record) => (record.context as { readonly message: string }).message
            );

            expect(loggedMessages).toEqual([
                "{\"type\":\"ready\",\"note\":\"a\\u001b[31mred2J\"}",
                "{\"type\":\"ready\",\"note\":\"half \\ud83d of an emoji\"}",
            ]);

            for (const loggedMessage of loggedMessages)
            {
                expect(/[\u0000-\u001F\u007F-\u009F]/.test(loggedMessage)).toBe(false);
                expect(loggedMessage.isWellFormed()).toBe(true);
            }

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("an unreadable message is cut to 500 code points, never through an emoji, and the control characters removed do not count towards the cut", async () =>
        {
            const run = startSupervisor();
            const worker = workerAt(run, 0);
            const emoji = "\u{1F642}";

            // As JSON each string gains its two quotes: 602, 500 and 501 code points.
            worker.send(emoji.repeat(600));
            worker.send(emoji.repeat(LOGGED_MESSAGE_CODE_POINTS - 2));
            worker.send(emoji.repeat(LOGGED_MESSAGE_CODE_POINTS - 1));
            // 510 code points as JSON, 500 once its ten DEL characters are removed.
            worker.send(`${"a".repeat(LOGGED_MESSAGE_CODE_POINTS - 2)}${"\x7f".repeat(10)}`);

            const loggedMessages = (await queueRecordsStartingWith("Worker 1 sent a message")).map(
                (record) => (record.context as { readonly message: string }).message
            );

            expect(loggedMessages).toEqual([
                `"${emoji.repeat(LOGGED_MESSAGE_CODE_POINTS - 1)}…`,
                `"${emoji.repeat(LOGGED_MESSAGE_CODE_POINTS - 2)}"`,
                `"${emoji.repeat(LOGGED_MESSAGE_CODE_POINTS - 1)}…`,
                `"${"a".repeat(LOGGED_MESSAGE_CODE_POINTS - 2)}"`,
            ]);
            expect(loggedMessages.map((loggedMessage) => Array.from(loggedMessage).length)).toEqual([501, 500, 501, 500]);
            expect(loggedMessages.every((loggedMessage) => loggedMessage.isWellFormed())).toBe(true);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });
    });

    describe("restarts", () =>
    {
        test("a worker that exits 0 after its ready report recycled as planned, and is replaced at once with the restart counted", async () =>
        {
            const run = startSupervisor();
            const firstWorker = workerAt(run, 0);

            firstWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            firstWorker.exitWith({ code: 0, signal: null });

            // No timer was advanced: the replacement is already started.
            const replacement = workerAt(run, 1);

            expect(slotOf(currentStatus(run), 1)).toEqual({
                slot: 1,
                pid: replacement.pid,
                state: WorkerSlotState.Starting,
                restarts: 1,
                restartsAt: null,
                lastExit: { code: 0, signal: null, at: STARTED_AT_ISO },
            });
            expect((await queueRecordsStartingWith("Worker 1 recycled")).map((record) => [record.levelName, record.message, record.context])).toEqual([
                ["INFO", "Worker 1 recycled itself as planned, and is replaced.", { pid: firstWorker.pid, code: 0, signal: null }],
            ]);

            replacement.reportReady(REPORTED_STOP_BUDGET_MS);
            replacement.exitWith({ code: 0, signal: null });

            expect(slotOf(currentStatus(run), 1)).toMatchObject({ pid: workerAt(run, 2).pid, restarts: 2 });
            expect((await queueLines()).filter((line) => line[0] === "WARN")).toEqual([]);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("a crash after the ready report leaves the slot failing with restartsAt in the status file, restarts it once the backoff has passed, and doubles the backoff for the next crash", async () =>
        {
            const run = startSupervisor();
            const firstWorker = workerAt(run, 0);

            firstWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            firstWorker.exitWith({ code: 1, signal: null });

            expect(slotOf(currentStatus(run), 1)).toEqual({
                slot: 1,
                pid: null,
                state: WorkerSlotState.Failing,
                restarts: 0,
                restartsAt: isoAfterStart(1_000),
                lastExit: { code: 1, signal: null, at: STARTED_AT_ISO },
            });

            await advanceTime(999);

            expect(run.spawner.spawnAttemptCount).toBe(1);

            await advanceTime(1);

            const secondWorker = workerAt(run, 1);

            expect(slotOf(currentStatus(run), 1)).toEqual({
                slot: 1,
                pid: secondWorker.pid,
                state: WorkerSlotState.Starting,
                restarts: 1,
                restartsAt: null,
                lastExit: { code: 1, signal: null, at: STARTED_AT_ISO },
            });

            secondWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            secondWorker.exitWith({ code: null, signal: "SIGKILL" });

            expect(slotOf(currentStatus(run), 1)).toMatchObject({
                state: WorkerSlotState.Failing,
                restartsAt: isoAfterStart(1_000 + 2_000),
                lastExit: { code: null, signal: "SIGKILL", at: isoAfterStart(1_000) },
            });

            await advanceTime(1_999);

            expect(run.spawner.spawnAttemptCount).toBe(2);

            await advanceTime(1);

            expect(slotOf(currentStatus(run), 1)).toMatchObject({ pid: workerAt(run, 2).pid, state: WorkerSlotState.Starting, restarts: 2 });

            const crashRecords = await queueRecordsStartingWith("Worker 1 exited with code 1");
            const killedRecords = await queueRecordsStartingWith("Worker 1 was ended by SIGKILL");

            expect(crashRecords.map((record) => [record.levelName, record.message, record.context])).toEqual([
                ["WARN", "Worker 1 exited with code 1, so it is restarted in 1000 ms.", { pid: firstWorker.pid, code: 1, signal: null }],
            ]);
            expect(killedRecords.map((record) => [record.levelName, record.message, record.context])).toEqual([
                ["WARN", "Worker 1 was ended by SIGKILL, so it is restarted in 2000 ms.", { pid: secondWorker.pid, code: null, signal: "SIGKILL" }],
            ]);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("a replacement that cannot be spawned is logged and retried after the next backoff, so a slot is never abandoned", async () =>
        {
            const run = startSupervisor();
            const firstWorker = workerAt(run, 0);

            firstWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            firstWorker.exitWith({ code: 1, signal: null });
            run.spawner.failNextSpawn(new Error("EAGAIN: resource temporarily unavailable, posix_spawn"));

            await advanceTime(1_000);

            expect(run.spawner.spawnAttemptCount).toBe(2);
            expect(run.hasSettled()).toBe(false);
            // The replacement never started, so it is not counted as a restart.
            expect(slotOf(currentStatus(run), 1)).toMatchObject({
                pid: null,
                state: WorkerSlotState.Failing,
                restarts: 0,
                restartsAt: isoAfterStart(1_000 + 2_000),
            });
            expect((await queueLines()).slice(-2)).toEqual([
                ["ERROR", "Worker 1 could not be started."],
                ["WARN", "Worker 1 could not be started, so it is restarted in 2000 ms."],
            ]);

            await advanceTime(2_000);

            expect(slotOf(currentStatus(run), 1)).toMatchObject({
                pid: workerAt(run, 1).pid,
                state: WorkerSlotState.Starting,
                restarts: 1,
            });

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        // Regression: a recycle counted its replacement before spawning it,
        // so a replacement whose spawn threw was counted as a restart that
        // never happened.
        test("regression: a recycled worker's replacement that cannot be spawned is not counted, the slot waits out a backoff, and the replacement that starts is counted once", async () =>
        {
            const run = startSupervisor();
            const firstWorker = workerAt(run, 0);

            firstWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            run.spawner.failNextSpawn(new Error("EMFILE: too many open files, posix_spawn"));
            firstWorker.exitWith({ code: 0, signal: null });

            expect(run.spawner.spawnAttemptCount).toBe(2);
            expect(slotOf(run.statusFile.lastWritten, 1)).toMatchObject({ pid: null, state: WorkerSlotState.Failing, restarts: 0 });

            await advanceTime(RestartPolicy.MAXIMUM_RESTART_DELAY_MS);

            expect(slotOf(run.statusFile.lastWritten, 1)).toMatchObject({
                pid: workerAt(run, 1).pid,
                state: WorkerSlotState.Starting,
                restarts: 1,
            });

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("a stop while a restart is pending cancels it: the slot is stopped with no restart time, no worker starts after, and no timer is left armed", async () =>
        {
            const run = startSupervisor();
            const firstWorker = workerAt(run, 0);

            firstWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            firstWorker.exitWith({ code: 1, signal: null });
            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
            expect(slotOf(run.statusFile.lastWritten, 1)).toMatchObject({ pid: null, state: WorkerSlotState.Stopped, restartsAt: null });
            expect(jest.getTimerCount()).toBe(0);
            // No worker was running, so no line says workers are being stopped.
            expect(await queueRecordsStartingWith("Stopping")).toEqual([]);

            await advanceTime(RestartPolicy.MAXIMUM_RESTART_DELAY_MS);

            expect(run.spawner.spawnAttemptCount).toBe(1);
        });
    });

    describe("stopping on a signal", () =>
    {
        for (const signalName of ["SIGTERM", "SIGINT"] as const)
        {
            test(`the first ${signalName} sends every worker SIGTERM, and once they have exited the supervisor removes its files, detaches its listeners and exits 0`, async () =>
            {
                const run = startSupervisor({ startOptions: { workers: 2 } });

                workerAt(run, 0).reportReady(REPORTED_STOP_BUDGET_MS);
                workerAt(run, 1).reportReady(6_000);
                deliverSignal(run, signalName);

                expect(run.spawner.spawned.map((worker) => worker.signalsReceived)).toEqual([["SIGTERM"], ["SIGTERM"]]);
                expect(await run.exitCode).toBe(0);
                expect(instanceFilesAreGone(run)).toBe(true);
                expect(ProcessTerminationListeners.current()).toEqual(listenersBeforeCase);
                expect(jest.getTimerCount()).toBe(0);
                expect((await queueLines()).slice(-5)).toEqual([
                    ["INFO", `Received ${signalName}, so the queue workers are stopped once their running jobs finish.`],
                    ["INFO", "Worker 1 stopped: it exited with code 0."],
                    ["INFO", "Worker 2 stopped: it exited with code 0."],
                    ["INFO", "Stopping 2 queue worker(s)."],
                    ["INFO", "The queue supervisor stopped."],
                ]);
                expect((await queueRecordsStartingWith("Stopping")).map((record) => record.context)).toEqual([{ stopBudgetMs: 6_000 }]);
            });
        }

        test("the stop waits up to the longest budget its running workers reported, not one a failing slot's last worker reported, then SIGKILLs the workers still running", async () =>
        {
            const spawner = new FakeWorkerSpawner(FIRST_WORKER_PID);

            spawner.signalReaction = "exits-on-sigkill";

            const run = startSupervisor({ spawner: spawner, startOptions: { workers: 3 } });

            workerAt(run, 0).reportReady(3_000);
            workerAt(run, 1).reportReady(8_000);
            workerAt(run, 2).reportReady(50_000);
            workerAt(run, 2).exitWith({ code: 1, signal: null });
            deliverSignal(run, "SIGTERM");

            // queue:status shows the workers stopping while the drain runs.
            expect(currentStatus(run).workers.map((slot) => slot.state)).toEqual([
                WorkerSlotState.Stopping,
                WorkerSlotState.Stopping,
                WorkerSlotState.Stopped,
            ]);

            await advanceTime(7_999);

            expect(run.spawner.spawned.map((worker) => worker.signalsReceived)).toEqual([["SIGTERM"], ["SIGTERM"], []]);

            await advanceTime(1);

            expect(run.spawner.spawned.map((worker) => worker.signalsReceived)).toEqual([["SIGTERM", "SIGKILL"], ["SIGTERM", "SIGKILL"], []]);
            // Asked to stop, and every worker has gone, even if by SIGKILL.
            expect(await run.exitCode).toBe(0);
            expect(instanceFilesAreGone(run)).toBe(true);
            expect((await queueRecordsStartingWith("Stopping")).map((record) => record.context)).toEqual([{ stopBudgetMs: 8_000 }]);
            expect((await queueRecordsStartingWith("Worker")).filter((record) => record.message.includes("did not stop")).map((record) => record.message)).toEqual([
                "Worker 1 did not stop within 8000 ms, so it is killed.",
                "Worker 2 did not stop within 8000 ms, so it is killed.",
            ]);
            // Each exit during the stop is written as it is heard.
            expect(run.statusFile.lastWritten.workers.map((slot) => [slot.state, slot.pid, slot.lastExit?.signal ?? null])).toEqual([
                [WorkerSlotState.Stopped, null, "SIGKILL"],
                [WorkerSlotState.Stopped, null, "SIGKILL"],
                [WorkerSlotState.Stopped, null, null],
            ]);
            // The failing slot's restart was cancelled, so no worker was started during the stop.
            expect(run.spawner.spawnAttemptCount).toBe(3);
        });

        test("a worker that has not reported its budget is waited for the fallback budget before it is killed", async () =>
        {
            const spawner = new FakeWorkerSpawner(FIRST_WORKER_PID);

            spawner.signalReaction = "exits-on-sigkill";

            const run = startSupervisor({ spawner: spawner });

            deliverSignal(run, "SIGTERM");
            await advanceTime(WorkerStopBudget.FALLBACK_MS - 1);

            expect(workerAt(run, 0).signalsReceived).toEqual(["SIGTERM"]);

            await advanceTime(1);

            expect(workerAt(run, 0).signalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
            expect(await run.exitCode).toBe(0);
            expect((await queueRecordsStartingWith("Stopping")).map((record) => record.context)).toEqual([
                { stopBudgetMs: WorkerStopBudget.FALLBACK_MS },
            ]);
        });

        test("copies of a signal inside 500 ms of the one acted on are one signal, whichever signal they are; one at 500 ms is passed on to the worker as SIGTERM", async () =>
        {
            const spawner = new FakeWorkerSpawner(FIRST_WORKER_PID);

            spawner.signalReaction = "manual";

            const run = startSupervisor({ spawner: spawner });
            const worker = workerAt(run, 0);

            worker.reportReady(REPORTED_STOP_BUDGET_MS);
            deliverSignal(run, "SIGTERM");
            await advanceTime(400);
            deliverSignal(run, "SIGINT");
            await advanceTime(99);
            // 499 ms after the signal acted on, and 99 ms after the last copy: still a copy.
            deliverSignal(run, "SIGTERM");

            expect(worker.signalsReceived).toEqual(["SIGTERM"]);

            await advanceTime(DUPLICATE_SIGNAL_WINDOW_MS - 499);
            deliverSignal(run, "SIGTERM");

            expect(worker.signalsReceived).toEqual(["SIGTERM", "SIGTERM"]);
            expect((await queueLines()).filter((line) => line[1].startsWith("Received"))).toEqual([
                ["INFO", "Received SIGTERM, so the queue workers are stopped once their running jobs finish."],
                ["WARN", "Received SIGTERM again, so each queue worker is told to stop its running job now."],
            ]);

            worker.exitWith({ code: 0, signal: null });

            expect(await run.exitCode).toBe(0);
        });

        test("a later signal is passed on only to the workers still running", async () =>
        {
            const run = startSupervisor({ startOptions: { workers: 2 } });
            const drainedWorker = workerAt(run, 0);
            const busyWorker = workerAt(run, 1);

            busyWorker.signalReaction = "manual";
            drainedWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            busyWorker.reportReady(REPORTED_STOP_BUDGET_MS);
            deliverSignal(run, "SIGINT");

            expect(drainedWorker.hasExited).toBe(true);

            await advanceTime(DUPLICATE_SIGNAL_WINDOW_MS);
            deliverSignal(run, "SIGINT");

            expect(drainedWorker.signalsReceived).toEqual(["SIGTERM"]);
            expect(busyWorker.signalsReceived).toEqual(["SIGTERM", "SIGTERM"]);

            busyWorker.exitWith({ code: 0, signal: null });

            expect(await run.exitCode).toBe(0);
        });

        test("a signal before any worker is ready stops them and exits 0, as queue:start's teardown after a readiness time-out needs", async () =>
        {
            const run = startSupervisor({ startOptions: { workers: 2 } });

            deliverSignal(run, "SIGTERM");

            expect(run.spawner.spawned.map((worker) => worker.signalsReceived)).toEqual([["SIGTERM"], ["SIGTERM"]]);
            expect(await run.exitCode).toBe(0);
            expect(instanceFilesAreGone(run)).toBe(true);
            expect((await queueLines()).at(-1)).toEqual(["INFO", "The queue supervisor stopped."]);
        });

        test("a signal while a failed start is stopping the workers sends them nothing more, and the supervisor still exits 1 for the failed start", async () =>
        {
            const spawner = new FakeWorkerSpawner(FIRST_WORKER_PID);

            spawner.signalReaction = "exits-on-sigkill";

            const run = startSupervisor({ spawner: spawner, startOptions: { workers: 2 } });
            const drainingWorker = workerAt(run, 1);

            drainingWorker.reportReady(1_000);
            workerAt(run, 0).exitWith({ code: 1, signal: null });
            deliverSignal(run, "SIGTERM");

            expect(drainingWorker.signalsReceived).toEqual(["SIGTERM"]);

            await advanceTime(1_000);

            expect(drainingWorker.signalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
            expect(await run.exitCode).toBe(1);
            expect((await queueLines()).at(-1)).toEqual(["ERROR", FAILED_START_LINE]);
        });

        test("a worker that cannot be sent a signal is logged and does not hold up the others, and is kept as a survivor once the kill wait has passed", async () =>
        {
            const spawner = new UnsignallableWorkerSpawner(FIRST_WORKER_PID, new Set([FIRST_WORKER_PID]));
            const run = startSupervisor({ spawner: spawner, startOptions: { workers: 2 } });
            const unsignallableWorker = workerAt(run, 0);
            const otherWorker = workerAt(run, 1);

            unsignallableWorker.reportReady(1_000);
            otherWorker.reportReady(1_000);
            deliverSignal(run, "SIGTERM");

            expect(otherWorker.signalsReceived).toEqual(["SIGTERM"]);
            expect(otherWorker.hasExited).toBe(true);

            await advanceTime(1_000);
            await advanceTime(ProcessTerminator.FORCED_KILL_WAIT_MS);

            expect(await run.exitCode).toBe(1);
            expect(spawner.refusedSignals).toEqual([
                { pid: unsignallableWorker.pid, signalName: "SIGTERM" },
                { pid: unsignallableWorker.pid, signalName: "SIGKILL" },
            ]);
            expect(
                (await queueRecordsStartingWith("Worker 1 could not be sent")).map((record) => [record.levelName, record.message, record.context])
            ).toEqual([
                ["WARN", "Worker 1 could not be sent SIGTERM.", { pid: unsignallableWorker.pid, reason: `kill EPERM: operation not permitted, pid ${unsignallableWorker.pid}` }],
                ["WARN", "Worker 1 could not be sent SIGKILL.", { pid: unsignallableWorker.pid, reason: `kill EPERM: operation not permitted, pid ${unsignallableWorker.pid}` }],
            ]);
            expect(slotOf(currentStatus(run), 1)).toMatchObject({ pid: unsignallableWorker.pid, state: WorkerSlotState.Stopping });

            unsignallableWorker.exitWith({ code: null, signal: "SIGKILL" });
        });
    });

    describe("the status file", () =>
    {
        test("the stop budget it records is the longest a slot's worker reported, or the fallback for one that has not, plus the wait for a kill", async () =>
        {
            const run = startSupervisor({ startOptions: { workers: 2 } });

            expect(currentStatus(run).stopBudgetMs).toBe(WorkerStopBudget.FALLBACK_MS + ProcessTerminator.FORCED_KILL_WAIT_MS);

            workerAt(run, 0).reportReady(10_000);

            // Slot 2 has not reported, so it still counts as the fallback.
            expect(currentStatus(run).stopBudgetMs).toBe(WorkerStopBudget.FALLBACK_MS + ProcessTerminator.FORCED_KILL_WAIT_MS);

            workerAt(run, 1).reportReady(40_000);

            expect(currentStatus(run).stopBudgetMs).toBe(40_000 + ProcessTerminator.FORCED_KILL_WAIT_MS);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("the stop budget is capped at the longest a timer can wait, so a worker reporting the maximum leaves a file every reader still accepts", async () =>
        {
            const run = startSupervisor();
            const reportedBudgets = [
                WorkerStopBudget.MAXIMUM_MS - ProcessTerminator.FORCED_KILL_WAIT_MS - 1,
                WorkerStopBudget.MAXIMUM_MS - ProcessTerminator.FORCED_KILL_WAIT_MS,
                WorkerStopBudget.MAXIMUM_MS,
            ];
            const recordedBudgets: number[] = [];

            for (const [index, reportedBudget] of reportedBudgets.entries())
            {
                workerAt(run, index).reportReady(reportedBudget);
                recordedBudgets.push(currentStatus(run).stopBudgetMs);
                workerAt(run, index).exitWith({ code: 0, signal: null });
            }

            expect(recordedBudgets).toEqual([WorkerStopBudget.MAXIMUM_MS - 1, WorkerStopBudget.MAXIMUM_MS, WorkerStopBudget.MAXIMUM_MS]);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("the heartbeat rewrites the status every 10 s when nothing changes, stamping the time of each write, and stops once run() settles", async () =>
        {
            const run = startSupervisor();
            const writesAtStart = run.statusFile.writtenSnapshots.length;

            await advanceTime(QueueSupervisor.HEARTBEAT_INTERVAL_MS - 1);

            expect(run.statusFile.writtenSnapshots.length).toBe(writesAtStart);

            await advanceTime(1);

            expect(run.statusFile.writtenSnapshots.length).toBe(writesAtStart + 1);
            expect(currentStatus(run).heartbeatAt).toBe(isoAfterStart(QueueSupervisor.HEARTBEAT_INTERVAL_MS));
            expect(currentStatus(run).startedAt).toBe(STARTED_AT_ISO);

            await advanceTime(QueueSupervisor.HEARTBEAT_INTERVAL_MS);

            expect(run.statusFile.writtenSnapshots.length).toBe(writesAtStart + 2);
            expect(currentStatus(run).heartbeatAt).toBe(isoAfterStart(2 * QueueSupervisor.HEARTBEAT_INTERVAL_MS));

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
            expect(jest.getTimerCount()).toBe(0);
        });

        test("a failed status write is logged in full once, the ones after it at debug with a count, the first write to succeed after them at info, and a later failure in full again", async () =>
        {
            const run = startSupervisor();
            const worker = workerAt(run, 0);

            blockStatusWrites(run.basePath);
            worker.reportReady(REPORTED_STOP_BUDGET_MS);
            await advanceTime(QueueSupervisor.HEARTBEAT_INTERVAL_MS);
            await advanceTime(QueueSupervisor.HEARTBEAT_INTERVAL_MS);

            // queue:status still shows the last state written.
            expect(slotOf(currentStatus(run), 1).state).toBe(WorkerSlotState.Starting);

            unblockStatusWrites(run.basePath);
            await advanceTime(QueueSupervisor.HEARTBEAT_INTERVAL_MS);

            expect(slotOf(currentStatus(run), 1).state).toBe(WorkerSlotState.Running);

            blockStatusWrites(run.basePath);
            await advanceTime(QueueSupervisor.HEARTBEAT_INTERVAL_MS);
            unblockStatusWrites(run.basePath);

            const statusRecords = (await recordsCapturedOnChannel(capturedLogs, "Queue")).filter(
                (record) => record.message.includes("status file")
            );

            expect(statusRecords.map((record) => [record.levelName, record.message])).toEqual([
                ["WARN", STATUS_WRITE_FAILURE_WARNING],
                ["DEBUG", "The queue supervisor still cannot write its status file (2 failed writes in a row)."],
                ["DEBUG", "The queue supervisor still cannot write its status file (3 failed writes in a row)."],
                [
                    "INFO",
                    "The queue supervisor can write its status file again, after 3 failed write(s) in a row, so " +
                    "queue:status, queue:stop and queue:start see the workers' current state again.",
                ],
                ["WARN", STATUS_WRITE_FAILURE_WARNING],
            ]);

            for (const failureRecord of statusRecords.filter((record) => record.levelName !== "INFO"))
            {
                const failureContext = failureRecord.context as { readonly statusFile: string; readonly reason: string };

                expect(failureContext.statusFile).toBe(run.statusFile.path);
                expect(failureContext.reason).toContain("EISDIR");
            }

            expect(statusRecords[3]?.context).toEqual({ statusFile: run.statusFile.path });

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("a first status write that fails rejects run() with the failure, removes the lock it had just written, and starts, binds and arms nothing", async () =>
        {
            const basePath = temporaryBasePath();

            blockStatusWrites(basePath);

            const run = startSupervisor({ basePath: basePath });
            const failure = await FailureCapture.rejection(async () => await run.exitCode, Error);

            expect(failure.message).toContain("EISDIR");
            expect(existsSync(run.pidFile.path)).toBe(false);
            expect(run.spawner.spawnAttemptCount).toBe(0);
            expect(run.listeners).toEqual(ProcessTerminationListeners.none());
            expect(jest.getTimerCount()).toBe(0);
        });

        test("a lock another supervisor has taken over is left to it at the stop, with the status file beside it", async () =>
        {
            const run = startSupervisor();

            workerAt(run, 0).reportReady(REPORTED_STOP_BUDGET_MS);
            run.pidFile.write(OTHER_SUPERVISOR_PID);
            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
            expect(run.pidFile.read()).toBe(OTHER_SUPERVISOR_PID);
            expect(existsSync(run.statusFile.path)).toBe(true);
        });

        test("Regression: a worker's exit heard after the supervisor removed its files recreated the status file, naming a supervisor that had gone", async () =>
        {
            const run = startSupervisor();
            const worker = workerAt(run, 0);

            worker.reportReady(REPORTED_STOP_BUDGET_MS);
            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
            expect(instanceFilesAreGone(run)).toBe(true);

            const writeAttemptsAtTheEnd = run.statusFile.writeAttemptCount;

            // The exit callback reaches the supervisor after it has finished with the worker, as
            // it did when the spawner's exit promise settled before the callback ran (Bun settles
            // a subprocess's own exit promise first). The supervisor must write nothing then.
            worker.spawnOptions.onExit({ code: 0, signal: null });

            expect(instanceFilesAreGone(run)).toBe(true);
            expect(run.statusFile.writeAttemptCount).toBe(writeAttemptsAtTheEnd);
        });
    });

    describe("the lock", () =>
    {
        test("a lock naming another live supervisor is refused: it exits 1 with its line, and writes, starts and binds nothing", async () =>
        {
            const basePath = temporaryBasePath();
            const lock = new QueuePidFile(basePath);

            lock.write(OTHER_SUPERVISOR_PID);

            const signaller = new ScriptedProcessSignaller().script(OTHER_SUPERVISOR_PID, { liveness: "always-alive" });
            const run = startSupervisor({ basePath: basePath, signaller: signaller });

            expect(await run.exitCode).toBe(1);
            expect(lock.read()).toBe(OTHER_SUPERVISOR_PID);
            expect(existsSync(run.statusFile.path)).toBe(false);
            expect(run.spawner.spawnAttemptCount).toBe(0);
            expect(run.listeners).toEqual(ProcessTerminationListeners.none());
            expect(signaller.alivenessCheckedPids).toEqual([OTHER_SUPERVISOR_PID]);
            expect([signaller.terminatedPids, signaller.killedPids]).toEqual([[], []]);

            const records = await recordsCapturedOnChannel(capturedLogs, "Queue");

            expect(records.map((record) => [record.levelName, record.message, record.context])).toEqual([
                [
                    "ERROR",
                    `Another queue supervisor (pid ${OTHER_SUPERVISOR_PID}) already runs from this directory, so this one exits.`,
                    { lock: lock.path },
                ],
            ]);
        });

        test("a lock naming a pid that is no longer running is taken over with a warning, and the dead supervisor's status is replaced", async () =>
        {
            const basePath = temporaryBasePath();
            const lock = new QueuePidFile(basePath);

            lock.write(OTHER_SUPERVISOR_PID);
            new QueueStatusFile(basePath).write(TestQueueSnapshots.of({ pid: OTHER_SUPERVISOR_PID }));

            const run = startSupervisor({ basePath: basePath });

            expect(lock.read()).toBe(process.pid);
            expect(currentStatus(run).pid).toBe(process.pid);
            expect(slotOf(currentStatus(run), 1).pid).toBe(workerAt(run, 0).pid);
            expect(run.signaller.alivenessCheckedPids).toEqual([OTHER_SUPERVISOR_PID]);

            const takeOverRecords = await queueRecordsStartingWith("The queue supervisor lock named");

            expect(takeOverRecords.map((record) => [record.levelName, record.message, record.context])).toEqual([
                [
                    "WARN",
                    `The queue supervisor lock named pid ${OTHER_SUPERVISOR_PID}, which is no longer running, so the supervisor ` +
                    "before this one was killed or crashed. The lock is taken over.",
                    { lock: lock.path },
                ],
            ]);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("a lock naming this process is its own: it is kept with no liveness check and no warning", async () =>
        {
            const basePath = temporaryBasePath();

            new QueuePidFile(basePath).write(process.pid);

            const run = startSupervisor({ basePath: basePath });

            expect(run.signaller.alivenessCheckedPids).toEqual([]);
            expect((await queueLines()).filter((line) => line[0] === "WARN")).toEqual([]);

            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);
        });

        test("a lock whose contents are no pid names no one, so it is taken over with no liveness check", async () =>
        {
            const unreadableContents = ["", "\n", "not a pid\n", "0\n", "-17\n", "1e21\n", "9007199254740993\n", "12 34\n"];

            for (const contents of unreadableContents)
            {
                const basePath = temporaryBasePath();

                mkdirSync(joinPath(basePath, "storage", "framework"), { recursive: true });
                writeFileSync(new QueuePidFile(basePath).path, contents, "utf-8");

                const run = startSupervisor({ basePath: basePath });

                expect({ contents: contents, checked: run.signaller.alivenessCheckedPids, lock: run.pidFile.read() }).toEqual({
                    contents: contents,
                    checked: [],
                    lock: process.pid,
                });

                deliverSignal(run, "SIGTERM");

                expect(await run.exitCode).toBe(0);
            }

            expect((await queueLines()).filter((line) => line[0] === "WARN" || line[0] === "ERROR")).toEqual([]);
        });
    });

    describe("running once", () =>
    {
        test("run() a second time is refused, while the first run is going and after it has settled, binding and starting nothing more", async () =>
        {
            const run = startSupervisor();
            const whileRunning = await FailureCapture.rejection(async () => await run.supervisor.run(), Error);

            expect(whileRunning.message).toBe("A queue supervisor runs once.");
            expect(run.spawner.spawnAttemptCount).toBe(1);

            // The refused call bound nothing, so the delivery still reaches the first run's listeners alone.
            deliverSignal(run, "SIGTERM");

            expect(await run.exitCode).toBe(0);

            const afterSettled = await FailureCapture.rejection(async () => await run.supervisor.run(), Error);

            expect(afterSettled.message).toBe("A queue supervisor runs once.");
            expect(existsSync(run.pidFile.path)).toBe(false);
            expect(ProcessTerminationListeners.current()).toEqual(listenersBeforeCase);
        });
    });
});
