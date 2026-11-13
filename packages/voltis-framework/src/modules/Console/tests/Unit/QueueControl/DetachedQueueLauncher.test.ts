import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { DetachedQueueLauncher } from "@voltis/modules/Console/QueueControl/DetachedQueueLauncher";
import type { QueueLaunchReport } from "@voltis/modules/Console/QueueControl/DetachedQueueLauncher";
import { DetachedQueueStopper } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { QueueLaunchReportRenderer } from "@voltis/modules/Console/QueueControl/QueueLaunchReportRenderer";
import type { ResolvedEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueInstanceFileError } from "@voltis/modules/Queue/Errors/QueueInstanceFileError";
import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import type { QueueStatusFileReading } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusFileReading";
import type { QueueStatusSnapshot, WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CaptureLogSeeder } from "@voltis/modules/Testing/Internal/Console/CaptureLogSeeder";
import { FakeDetachedProcessSpawner } from "@voltis/modules/Testing/Internal/Process/FakeDetachedProcessSpawner";
import type { FakeDetachedProcess } from "@voltis/modules/Testing/Internal/Process/FakeDetachedProcessSpawner";
import { LowestFreeDescriptorProbe } from "@voltis/modules/Testing/Internal/Process/LowestFreeDescriptorProbe";
import { ScriptedProcessSignaller } from "@voltis/modules/Testing/Internal/Process/ScriptedProcessSignaller";
import { TestQueueSnapshots } from "@voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * `queue:start`'s engine. It spawns the supervisor detached, waits until
 * the status file shows every worker of THAT supervisor taking jobs, and
 * otherwise stops what it started and says whether anything is left
 * running. A start that says "nothing is left running" while a worker
 * runs leaves a process taking jobs that no command knows about.
 *
 * The pid file, the status file and the capture log are the real classes
 * on a temp app root per case; the supervisor is a fake child (the shared
 * `FakeDetachedProcessSpawner`) and every liveness check and signal goes
 * through the shared `ScriptedProcessSignaller`, so no case spawns or
 * signals a real process. Each case plays the supervisor by writing the
 * files a real one writes, and by settling the fake child's exit.
 */

/** The pid the fake spawner gives the supervisor each case starts. */
const SUPERVISOR_PID: number = 61_000;

/** The pid of a supervisor some other start ran. */
const FOREIGN_SUPERVISOR_PID: number = 71_000;

const FIRST_WORKER_PID: number = TestQueueSnapshots.FIRST_WORKER_PID;
const SECOND_WORKER_PID: number = TestQueueSnapshots.FIRST_WORKER_PID + 1;

/**
 * A readiness budget shorter than one of the launcher's 150 ms polls, so a
 * start that is not ready is judged at its second read of the status file.
 */
const READINESS_TIMEOUT_MS: number = 100;

/**
 * The smallest stop budget a status file can record, so a worker that
 * ignores SIGTERM is judged after a 1 ms wait rather than a real budget.
 */
const SHORTEST_STOP_BUDGET_MS: number = 1;

/** A heartbeat an hour old, far outside the window in which it vouches for a pid. */
const STALE_HEARTBEAT_AGE_MS: number = 3_600_000;

/**
 * The real status file, counting its reads, so a case can change the
 * files only once the launcher has read the snapshot it means to test.
 */
class ObservedQueueStatusFile extends QueueStatusFile
{
    public static override readonly displayName: string = "ObservedQueueStatusFile";

    public readCount: number = 0;

    private readonly readWaiters: { readonly readCount: number; readonly resolve: () => void }[] = [];

    public override read(): QueueStatusFileReading
    {
        const statusReading = super.read();

        this.readCount += 1;

        for (const waiter of this.readWaiters.filter((pending) => pending.readCount <= this.readCount))
        {
            this.readWaiters.splice(this.readWaiters.indexOf(waiter), 1);
            waiter.resolve();
        }

        return statusReading;
    }

    /** Settles at the next read of the file, by anyone. */
    public nextRead(): Promise<void>
    {
        const waiter = Promise.withResolvers<void>();

        this.readWaiters.push({ readCount: this.readCount + 1, resolve: waiter.resolve });

        return waiter.promise;
    }
}

type LauncherHarness = {
    readonly launcher: DetachedQueueLauncher;
    readonly spawner: FakeDetachedProcessSpawner;
    readonly signaller: ScriptedProcessSignaller;
    readonly pidFile: QueuePidFile;
    readonly statusFile: ObservedQueueStatusFile;
    readonly captureLog: QueueCaptureLog;
    readonly entry: ResolvedEntry;
};

let appRoot: string;

function createHarness(): LauncherHarness
{
    const spawner = new FakeDetachedProcessSpawner(SUPERVISOR_PID);
    const signaller = new ScriptedProcessSignaller();
    const pidFile = new QueuePidFile(appRoot);
    const statusFile = new ObservedQueueStatusFile(appRoot);
    const captureLog = new QueueCaptureLog(appRoot);
    const entryPath = joinPath(appRoot, "main.ts");

    writeFileSync(entryPath, "// The app's entry, which the fake spawner never runs.\n", "utf-8");

    return {
        launcher: new DetachedQueueLauncher({
            basePath: appRoot,
            pidFile: pidFile,
            statusFile: statusFile,
            signaller: signaller,
            spawner: spawner,
            captureLog: captureLog,
        }),
        spawner: spawner,
        signaller: signaller,
        pidFile: pidFile,
        statusFile: statusFile,
        captureLog: captureLog,
        entry: { absolutePath: entryPath, relativePath: "main.ts" },
    };
}

function startOptionsOf(overrides: Partial<QueueStartOptions> = {}): QueueStartOptions
{
    return { ...TestQueueSnapshots.START_OPTIONS, ...overrides };
}

/** Starts a launch with the case's short readiness budget; the supervisor is spawned before this returns. */
function launch(
    harness: LauncherHarness,
    options: { readonly startOptions?: QueueStartOptions; readonly readinessTimeoutMs?: number } = {}
): Promise<QueueLaunchReport>
{
    return harness.launcher.launch({
        entry: harness.entry,
        startOptions: options.startOptions ?? startOptionsOf(),
        readinessTimeoutMs: options.readinessTimeoutMs ?? READINESS_TIMEOUT_MS,
    });
}

/** A snapshot written by the supervisor this case starts, with these workers and the shortest stop budget. */
function ourSnapshotOf(
    workers: readonly WorkerSlotSnapshot[],
    heartbeatAgeMs: number = 0
): QueueStatusSnapshot
{
    return TestQueueSnapshots.of({
        pid: SUPERVISOR_PID,
        stopBudgetMs: SHORTEST_STOP_BUDGET_MS,
        startOptions: startOptionsOf({ workers: workers.length }),
        workers: workers,
    }, heartbeatAgeMs);
}

function workerIn(slot: number, state: WorkerSlotState): WorkerSlotSnapshot
{
    return TestQueueSnapshots.worker(slot, { state: state });
}

/** Narrows a report to one outcome, failing the case naming the outcome that arrived instead. */
function expectOutcome<Outcome extends QueueLaunchReport["outcome"]>(
    report: QueueLaunchReport,
    outcome: Outcome
): Extract<QueueLaunchReport, { outcome: Outcome }>
{
    expect(report.outcome).toBe(outcome);

    if (report.outcome !== outcome)
    {
        throw new Error(`Expected a '${outcome}' report, got '${report.outcome}'.`);
    }

    // The check above proves the outcome; TypeScript cannot narrow a
    // union through a generic comparison, so the cast states it.
    return report as Extract<QueueLaunchReport, { outcome: Outcome }>;
}

/** Makes the fake supervisor exit on the first signal its handle is sent, as one that stops promptly does. */
function exitOnFirstSignal(supervisor: FakeDetachedProcess): void
{
    supervisor.onKillSignal = function exitWhenSignalled(): void
    {
        supervisor.exitWith(0);
    };
}

/**
 * Lets every promise continuation already queued run, so a signal the
 * launcher sends once a wait has ended is sent before the case looks.
 * Faked timers stop a timer from standing in for this.
 */
async function settlePendingContinuations(): Promise<void>
{
    for (let turn = 0; turn < 50; turn += 1)
    {
        await Promise.resolve();
    }
}

function appendToCaptureLog(harness: LauncherHarness, text: string): void
{
    appendFileSync(harness.captureLog.path, text, "utf-8");
}

/** What `queue:start` prints for a report, stdout and stderr together. */
function renderedTextOf(report: QueueLaunchReport): string
{
    const captured = CapturedConsoleStreams.create();
    const io = new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);

    new QueueLaunchReportRenderer(io).render(report, false);

    return `${captured.stdout()}${captured.stderr()}`;
}

describe("DetachedQueueLauncher", () =>
{
    beforeEach(async () =>
    {
        // Heartbeats are written and judged on the framework clock, so it
        // is bound for every case, whatever ran in this process before.
        Clock.bind(new SystemClock());
        appRoot = await mkdtemp(joinPath(tmpdir(), "voltis-queue-launcher-"));
    });

    afterEach(async () =>
    {
        // A case that failed while timers were faked must not leave them
        // faked for the next one.
        jest.useRealTimers();
        await rm(appRoot, { recursive: true, force: true });
    });

    describe("refusals before anything is spawned", () =>
    {
        test("a missing entry is entry-missing with the absolute path it looked for, and nothing is spawned, signalled or created", async () =>
        {
            const harness = createHarness();

            rmSync(harness.entry.absolutePath);

            const report = expectOutcome(await launch(harness), "entry-missing");

            expect(report.attemptedPath).toBe(harness.entry.absolutePath);
            expect(harness.spawner.spawnAttemptCount).toBe(0);
            expect(harness.signaller.alivenessCheckedPids).toEqual([]);
            expect(existsSync(harness.captureLog.path)).toBe(false);
        });

        // Regression: only the path's existence was checked, so a directory
        // passed and the supervisor failed later, inside bun.
        test("regression: a directory at the entry's path is entry-missing, and nothing is spawned", async () =>
        {
            const harness = createHarness();

            rmSync(harness.entry.absolutePath);
            mkdirSync(harness.entry.absolutePath);

            const report = expectOutcome(await launch(harness), "entry-missing");

            expect(report.attemptedPath).toBe(harness.entry.absolutePath);
            expect(harness.spawner.spawnAttemptCount).toBe(0);
        });

        // Regression: a window that is not a whole number of milliseconds was
        // found out only after the spawn, and NaN never ended the wait.
        test.each([
            ["NaN", Number.NaN],
            ["a negative wait", -1],
            ["a fraction of a millisecond", 1.5],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["a wait past the timer ceiling", PromiseSettlement.MAX_WINDOW_MS + 1],
        ])("regression: a readiness window of %s is refused before anything is spawned", async (_, readinessTimeoutMs) =>
        {
            const harness = createHarness();

            const failure = await FailureCapture.rejection(async () => await launch(harness, { readinessTimeoutMs: readinessTimeoutMs }), RangeError);

            expect(failure.message).toContain("readinessTimeoutMs must be a whole number of milliseconds");
            expect(harness.spawner.spawnAttemptCount).toBe(0);
            expect(existsSync(harness.captureLog.path)).toBe(false);
        });

        test("a lock naming a live supervisor is already-running with its pid, nothing is spawned, and the lock is left as it was", async () =>
        {
            const harness = createHarness();

            harness.pidFile.write(FOREIGN_SUPERVISOR_PID);
            harness.signaller.script(FOREIGN_SUPERVISOR_PID, { liveness: "always-alive" });

            const report = expectOutcome(await launch(harness), "already-running");

            expect(report.pid).toBe(FOREIGN_SUPERVISOR_PID);
            expect(harness.spawner.spawnAttemptCount).toBe(0);
            expect(harness.signaller.terminatedPids).toEqual([]);
            expect(harness.pidFile.read()).toBe(FOREIGN_SUPERVISOR_PID);
            expect(existsSync(harness.captureLog.path)).toBe(false);
        });

        test("a lock left by a supervisor that has died does not block the start, since its liveness is checked", async () =>
        {
            const harness = createHarness();

            harness.pidFile.write(FOREIGN_SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Running)]));

            const report = await launch(harness);

            expect(report.outcome).toBe("started");
            expect(harness.signaller.alivenessCheckedPids[0]).toBe(FOREIGN_SUPERVISOR_PID);
            expect(harness.spawner.spawnAttemptCount).toBe(1);
        });

        test("a lock whose contents are not a pid is no running supervisor, so nothing is asked about its liveness and the start goes ahead", async () =>
        {
            const harness = createHarness();

            mkdirSync(dirnamePath(harness.pidFile.path), { recursive: true });
            writeFileSync(harness.pidFile.path, "\x1B[2J61000\n", "utf-8");
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Running)]));

            const report = await launch(harness);

            expect(report.outcome).toBe("started");
            expect(harness.signaller.alivenessCheckedPids).toEqual([]);
        });

        test.each([
            ["the lock", "lock", (harness: LauncherHarness): string => harness.pidFile.path],
            ["the status file", "status-file", (harness: LauncherHarness): string => harness.statusFile.path],
        ])("regression: a directory where %s should be fails the start with QueueInstanceFileError naming the path, before anything is spawned or the capture log is opened", async (_, file, pathOf) =>
        {
            // A directory at the status file's path was found only by the
            // supervisor's first write, after the spawn, and by the wait for
            // readiness, with a bare EISDIR that named no path.
            const harness = createHarness();

            mkdirSync(pathOf(harness), { recursive: true });

            const failure = await FailureCapture.rejection(async () => await launch(harness), QueueInstanceFileError);

            expect([failure.file, failure.path, failure.problem]).toEqual([file, pathOf(harness), { problem: "not-a-file", found: "a directory" }]);
            expect(harness.spawner.spawnAttemptCount).toBe(0);
            expect(existsSync(harness.captureLog.path)).toBe(false);
        });

        test("a status file that cannot be read as a snapshot does not stop the start, since the supervisor writes a new one", async () =>
        {
            const harness = createHarness();

            mkdirSync(dirnamePath(harness.statusFile.path), { recursive: true });
            writeFileSync(harness.statusFile.path, "{ half a snapshot", "utf-8");

            const pendingReport = launch(harness, { readinessTimeoutMs: 5_000 });

            await harness.statusFile.nextRead();
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Running)]));

            expect(expectOutcome(await pendingReport, "started").pid).toBe(SUPERVISOR_PID);
        });
    });

    describe("the spawn", () =>
    {
        test("the supervisor is spawned with the bun binary running queue:start, on the absolute entry, as queue:start --supervise with no colour and every option the start was given, from the app root", async () =>
        {
            const harness = createHarness();
            const startOptions = startOptionsOf({
                workers: 3,
                connection: "reports",
                queues: "high,low",
                maxJobs: 50,
                maxSeconds: 3_600,
            });

            harness.statusFile.write(ourSnapshotOf([
                workerIn(1, WorkerSlotState.Running),
                workerIn(2, WorkerSlotState.Running),
                workerIn(3, WorkerSlotState.Running),
            ]));

            await launch(harness, { startOptions: startOptions });

            const spawnOptions = harness.spawner.latest.spawnOptions;

            expect(spawnOptions.argumentVector).toEqual([
                process.execPath,
                harness.entry.absolutePath,
                "queue:start",
                "--supervise",
                "--no-ansi",
                "--workers=3",
                "--connection=reports",
                "--queue=high,low",
                "--max-jobs=50",
                "--max-seconds=3600",
            ]);
            expect(spawnOptions.workingDirectory).toBe(appRoot);
            expect(spawnOptions.stdioFileDescriptor).toBeGreaterThanOrEqual(0);
        });

        test("options left at their defaults add no flag, so the supervisor's workers use the default connection, every queue and no limits", async () =>
        {
            const harness = createHarness();

            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Running)]));

            await launch(harness);

            expect(harness.spawner.latest.spawnOptions.argumentVector.slice(2)).toEqual([
                "queue:start",
                "--supervise",
                "--no-ansi",
                "--workers=1",
            ]);
        });

        test("the supervisor is unref'd, so queue:start can exit and leave it running", async () =>
        {
            const harness = createHarness();

            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Running)]));

            await launch(harness);

            expect(harness.spawner.latest.unrefCallCount).toBe(1);
        });

        test("a spawn that throws passes its error on unchanged, and the capture log's descriptor was closed, so the same descriptor number is free again", async () =>
        {
            const harness = createHarness();
            const spawnRefusal = new Error("EAGAIN: the spawn was refused");

            harness.spawner.failNextSpawn(spawnRefusal);

            // The launcher's own capture descriptor receives the number
            // recorded now, and a leaked descriptor would still hold it.
            const descriptorProbe = LowestFreeDescriptorProbe.record(() => harness.captureLog.openForAppend());
            const failure = await FailureCapture.rejection(async () => await launch(harness), Error);

            expect(failure).toBe(spawnRefusal);
            expect(harness.spawner.spawnAttemptCount).toBe(1);
            descriptorProbe.expectFreeAgain("an append after the failed spawn\n");
        });
    });

    describe("readiness", () =>
    {
        test("the start is reported once every worker of its own supervisor is running, with that snapshot's workers, never while one is still starting", async () =>
        {
            const harness = createHarness();

            harness.statusFile.write(ourSnapshotOf([
                workerIn(1, WorkerSlotState.Running),
                workerIn(2, WorkerSlotState.Starting),
            ]));

            const pendingReport = launch(harness, { readinessTimeoutMs: 5_000 });

            await harness.statusFile.nextRead();
            harness.statusFile.write(ourSnapshotOf([
                workerIn(1, WorkerSlotState.Running),
                workerIn(2, WorkerSlotState.Running),
            ]));

            const report = expectOutcome(await pendingReport, "started");

            expect(report.pid).toBe(SUPERVISOR_PID);
            expect(report.workers.map((worker) => [worker.slot, worker.pid, worker.state])).toEqual([
                [1, FIRST_WORKER_PID, WorkerSlotState.Running],
                [2, SECOND_WORKER_PID, WorkerSlotState.Running],
            ]);
            expect(report.entryRelativePath).toBe("main.ts");
            expect(report.capturePath).toBe(harness.captureLog.path);
            expect(harness.signaller.terminatedPids).toEqual([]);
        });

        test("a worker that is failing, stopping or stopped is not taking jobs, so a snapshot holding one is not readiness", async () =>
        {
            const harness = createHarness();

            harness.statusFile.write(ourSnapshotOf([
                workerIn(1, WorkerSlotState.Running),
                workerIn(2, WorkerSlotState.Failing),
                workerIn(3, WorkerSlotState.Stopping),
                workerIn(4, WorkerSlotState.Stopped),
            ]));

            const pendingReport = launch(harness, { readinessTimeoutMs: 5_000 });

            await harness.statusFile.nextRead();
            harness.statusFile.write(ourSnapshotOf([1, 2, 3, 4].map((slot) => workerIn(slot, WorkerSlotState.Running))));

            const report = expectOutcome(await pendingReport, "started");

            expect(report.workers.every((worker) => worker.state === WorkerSlotState.Running)).toBe(true);
        });

        test("a snapshot the status file refuses is no snapshot, though every worker in it says running, and the wait goes on to the next one", async () =>
        {
            const harness = createHarness();

            // Every worker running, but a stop budget of 0, which no
            // supervisor writes: the status file refuses the whole snapshot.
            mkdirSync(dirnamePath(harness.statusFile.path), { recursive: true });
            writeFileSync(harness.statusFile.path, JSON.stringify({
                ...ourSnapshotOf([workerIn(1, WorkerSlotState.Running)]),
                stopBudgetMs: 0,
            }), "utf-8");

            const pendingReport = launch(harness, { readinessTimeoutMs: 5_000 });

            await harness.statusFile.nextRead();
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Running)]));

            const report = expectOutcome(await pendingReport, "started");

            expect(report.workers).toHaveLength(1);
            expect(harness.statusFile.readCount).toBeGreaterThanOrEqual(3);
        });

        test("a snapshot that is already ready is taken even with no time left to wait, since readiness is judged before the deadline", async () =>
        {
            const harness = createHarness();

            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Running)]));

            const report = await launch(harness, { readinessTimeoutMs: 0 });

            expect(report.outcome).toBe("started");
        });

        test("a snapshot and a lock from another supervisor are never taken for this start: it times out, stops only its own supervisor through its handle, and leaves the other's files alone", async () =>
        {
            const harness = createHarness();
            const foreignSnapshot = TestQueueSnapshots.of({ pid: FOREIGN_SUPERVISOR_PID });

            harness.statusFile.write(foreignSnapshot);

            const pendingReport = launch(harness);

            // A start racing this one took the lock after this one checked it.
            harness.pidFile.write(FOREIGN_SUPERVISOR_PID);
            harness.signaller.script(FOREIGN_SUPERVISOR_PID, { liveness: "dies-on-terminate" });
            exitOnFirstSignal(harness.spawner.latest);

            const report = expectOutcome(await pendingReport, "readiness-timed-out");

            expect(report.readyWorkers).toBe(0);
            expect(report.stoppedEverything).toBe(true);
            expect(harness.spawner.latest.killSignalsReceived).toEqual(["SIGTERM"]);
            expect(harness.signaller.terminatedPids).toEqual([]);
            expect(harness.pidFile.read()).toBe(FOREIGN_SUPERVISOR_PID);
            expect(harness.statusFile.read()).toEqual({ outcome: "read", snapshot: foreignSnapshot });
        });

        test("a start waits up to a minute for its workers by default, since each one boots the app and opens its lease thread's connection", () =>
        {
            expect(DetachedQueueLauncher.START_READINESS_TIMEOUT_MS).toBe(60_000);
        });
    });

    describe("a supervisor that exits during the start", () =>
    {
        test("one that stopped its own workers and removed its files is start-failed with its exit code and only this start's captured output, and nothing is signalled", async () =>
        {
            const harness = createHarness();

            // The emoji makes the earlier output's byte length differ from
            // its UTF-16 length, so a tail offset taken in the wrong unit
            // would show part of it.
            CaptureLogSeeder.seed(harness.captureLog, "an earlier start's output \u{1F642}\n");

            // The launcher reads this snapshot while it waits; both workers
            // in it have exited by the time the supervisor does.
            harness.statusFile.write(ourSnapshotOf([
                workerIn(1, WorkerSlotState.Running),
                workerIn(2, WorkerSlotState.Starting),
            ]));

            const pendingReport = launch(harness, { readinessTimeoutMs: 5_000 });

            await harness.statusFile.nextRead();
            harness.statusFile.remove();
            appendToCaptureLog(harness, "Worker 2 exited with code 1 before it was ready.\nStopping the other workers.\n");
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");

            expect(report.exitCode).toBe(1);
            expect(report.survivingWorkerPids).toEqual([]);
            expect(report.statusFile).toEqual({ standing: "accounted-for" });
            expect(report.captureTail).toBe("Worker 2 exited with code 1 before it was ready.\nStopping the other workers.");
            expect(report.capturePath).toBe(harness.captureLog.path);
            expect(harness.signaller.terminatedPids).toEqual([]);
            expect(harness.signaller.killedPids).toEqual([]);
        });

        test("an exit of 0 before every worker was ready is still a failed start, never taken as a finished one", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.spawner.latest.exitWith(0);

            expect(expectOutcome(await pendingReport, "start-failed").exitCode).toBe(0);
        });

        test("an exit whose code could not be read is start-failed with exitCode null, since the exit itself is the fact that matters", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.spawner.latest.failExit(new Error("the exit code was lost"));

            const report = expectOutcome(await pendingReport, "start-failed");

            expect(report.exitCode).toBeNull();
            expect(report.captureTail).toBe("");
        });

        test("after a supervisor that crashed leaving a worker it recorded, the worker is stopped and the files removed, so the report says nothing is left running", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            // The crash comes before the launcher reads the files, so only
            // the files themselves lead it to the worker.
            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Starting)]));
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "dies-on-terminate" });
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");

            expect(report.survivingWorkerPids).toEqual([]);
            expect(report.statusFile).toEqual({ standing: "accounted-for" });
            expect(harness.signaller.terminatedPids).toEqual([FIRST_WORKER_PID]);
            expect(existsSync(harness.pidFile.path)).toBe(false);
            expect(existsSync(harness.statusFile.path)).toBe(false);
            expect(renderedTextOf(report)).toContain("The queue workers could not start (the supervisor exited with code 1) — nothing is left running.");
        });

        // Regression: the stop found no workers in a status file it could
        // not read, and the report took that as none left running.
        test("regression: after a supervisor that crashed leaving a status file that cannot be read, the report names the file and its reason, keeps both files, and never says nothing is left running", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.pidFile.write(SUPERVISOR_PID);
            mkdirSync(dirnamePath(harness.statusFile.path), { recursive: true });
            writeFileSync(harness.statusFile.path, "[]", "utf-8");
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");
            const renderedText = renderedTextOf(report);

            expect(report.survivingWorkerPids).toEqual([]);
            expect(report.statusFile).toEqual({
                standing: "unreadable",
                path: harness.statusFile.path,
                reason: "its contents are not a JSON object",
            });
            expect(harness.signaller.terminatedPids).toEqual([]);
            expect(harness.pidFile.read()).toBe(SUPERVISOR_PID);
            expect(existsSync(harness.statusFile.path)).toBe(true);
            expect(renderedText).toContain(`The status file at '${harness.statusFile.path}' cannot be read: its contents are not a JSON object.`);
            expect(renderedText.includes("nothing is left running")).toBe(false);
        });

        test("a status file that cannot be read when the supervisor exits is still reported, though every worker in the snapshot read while waiting has gone", async () =>
        {
            const harness = createHarness();

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([
                workerIn(1, WorkerSlotState.Running),
                workerIn(2, WorkerSlotState.Starting),
            ]));

            const pendingReport = launch(harness, { readinessTimeoutMs: 5_000 });

            // The snapshot read while waiting names both workers, which have
            // gone; a worker started after it is recorded only in the file,
            // which can no longer be read.
            await harness.statusFile.nextRead();
            writeFileSync(harness.statusFile.path, "{ half a snapshot", "utf-8");
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");

            expect(report.survivingWorkerPids).toEqual([]);
            expect(report.statusFile).toMatchObject({ standing: "unreadable", path: harness.statusFile.path });
            expect(renderedTextOf(report).includes("nothing is left running")).toBe(false);
        });

        test("after a supervisor that crashed beside a status file naming another supervisor, that supervisor's workers are never signalled, its file is kept, and the report says this start's workers could not all be checked", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(TestQueueSnapshots.of({ pid: FOREIGN_SUPERVISOR_PID }));
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "dies-on-terminate" });
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");
            const renderedText = renderedTextOf(report);

            expect(report.survivingWorkerPids).toEqual([]);
            expect(report.statusFile).toEqual({
                standing: "names-another-supervisor",
                path: harness.statusFile.path,
                pid: FOREIGN_SUPERVISOR_PID,
            });
            expect(harness.signaller.terminatedPids).toEqual([]);
            expect(harness.statusFile.read()).toMatchObject({ outcome: "read", snapshot: { pid: FOREIGN_SUPERVISOR_PID } });
            expect(renderedText).toContain(`names another supervisor, pid ${FOREIGN_SUPERVISOR_PID}`);
            expect(renderedText.includes("nothing is left running")).toBe(false);
        });

        test("regression: a worker that ignores SIGTERM, with a heartbeat too old to vouch for its pid, is named by pid with a ps -p hint and the files are kept, never reported as nothing left running", async () =>
        {
            const harness = createHarness();

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Starting)], STALE_HEARTBEAT_AGE_MS));
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "dies-on-kill" });

            const pendingReport = launch(harness, { readinessTimeoutMs: 5_000 });

            await harness.statusFile.nextRead();
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");
            const renderedText = renderedTextOf(report);

            // Named once, though both the files and the snapshot read
            // while waiting name it.
            expect(report.survivingWorkerPids).toEqual([FIRST_WORKER_PID]);
            expect(harness.signaller.terminatedPids).toEqual([FIRST_WORKER_PID]);
            expect(harness.signaller.killedPids).toEqual([]);
            expect(harness.statusFile.read()).toMatchObject({ outcome: "read", snapshot: { workers: [{ pid: FIRST_WORKER_PID }] } });
            expect(harness.pidFile.read()).toBe(SUPERVISOR_PID);
            expect(renderedText).toContain(`could not be stopped: pid ${FIRST_WORKER_PID}.`);
            expect(renderedText).toContain(`ps -p ${FIRST_WORKER_PID}`);
            expect(renderedText.includes("nothing is left running")).toBe(false);
        });

        test("a worker that ignores SIGTERM, recorded only in files the launcher never read while waiting, is still named as surviving", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Starting)], STALE_HEARTBEAT_AGE_MS));
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "dies-on-kill" });
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");

            expect(report.survivingWorkerPids).toEqual([FIRST_WORKER_PID]);
            expect(harness.pidFile.read()).toBe(SUPERVISOR_PID);
        });

        test("a worker that ignores SIGTERM is SIGKILLed when a fresh heartbeat vouches for its pid, so nothing is left running", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Starting)]));
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "dies-on-kill" });
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");

            expect(report.survivingWorkerPids).toEqual([]);
            expect(harness.signaller.killedPids).toEqual([FIRST_WORKER_PID]);
            expect(existsSync(harness.statusFile.path)).toBe(false);
        });

        test("a worker named in the snapshot read while waiting, still running after the files went, is reported as surviving, and is not signalled with nothing to vouch for it", async () =>
        {
            const harness = createHarness();

            harness.statusFile.write(ourSnapshotOf([
                workerIn(1, WorkerSlotState.Running),
                workerIn(2, WorkerSlotState.Starting),
            ]));
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "always-alive" });

            const pendingReport = launch(harness, { readinessTimeoutMs: 5_000 });

            await harness.statusFile.nextRead();
            harness.statusFile.remove();
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");

            expect(report.survivingWorkerPids).toEqual([FIRST_WORKER_PID]);
            expect(harness.signaller.terminatedPids).toEqual([]);
            expect(harness.signaller.killedPids).toEqual([]);
        });

        // Regression: the lock still named the supervisor after it exited,
        // so queue:stop's engine checked that pid and signalled whatever
        // process had been given it since.
        test("regression: a supervisor that exited with its lock still naming it is never signalled, though a process now answers to its pid, while the worker it recorded is stopped", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Starting)]));
            harness.signaller.script(SUPERVISOR_PID, { liveness: "always-alive" });
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "dies-on-terminate" });
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");

            expect(report.survivingWorkerPids).toEqual([]);
            expect(harness.signaller.terminatedPids).toEqual([FIRST_WORKER_PID]);
            expect(harness.signaller.killedPids).toEqual([]);
            expect(harness.signaller.alivenessCheckedPids.includes(SUPERVISOR_PID)).toBe(false);
        });

        test("a lock that names another supervisor is not ours to stop: its process is never signalled and its files are kept", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.pidFile.write(FOREIGN_SUPERVISOR_PID);
            harness.statusFile.write(TestQueueSnapshots.of({ pid: FOREIGN_SUPERVISOR_PID }));
            harness.signaller.script(FOREIGN_SUPERVISOR_PID, { liveness: "dies-on-terminate" });
            harness.signaller.script(TestQueueSnapshots.FIRST_WORKER_PID, { liveness: "dies-on-terminate" });
            harness.spawner.latest.exitWith(1);

            const report = expectOutcome(await pendingReport, "start-failed");

            // This start's supervisor never took the lock, so it started no
            // worker, and nothing in the files is this start's to check.
            expect(report.survivingWorkerPids).toEqual([]);
            expect(report.statusFile).toEqual({ standing: "accounted-for" });
            expect(harness.signaller.terminatedPids).toEqual([]);
            expect(harness.pidFile.read()).toBe(FOREIGN_SUPERVISOR_PID);
            expect(harness.statusFile.read()).toMatchObject({ outcome: "read", snapshot: { pid: FOREIGN_SUPERVISOR_PID } });
        });
    });

    describe("an instance file that cannot be read once the supervisor is spawned", () =>
    {
        // Regression: the error was passed on with the supervisor still
        // running, so a failed start left workers taking jobs.
        test("regression: a directory made at the status file's path after the spawn stops the supervisor through its handle before the error is passed on", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            // The path is judged once before the spawn, finding nothing, so it
            // turns into a directory only after.
            mkdirSync(harness.statusFile.path, { recursive: true });
            exitOnFirstSignal(harness.spawner.latest);

            const failure = await FailureCapture.rejection(async () => await pendingReport, QueueInstanceFileError);

            expect(failure.path).toBe(harness.statusFile.path);
            expect(harness.spawner.latest.killSignalsReceived).toEqual(["SIGTERM"]);
            expect(harness.signaller.terminatedPids).toEqual([]);
        });

        test("a lock that cannot be read when a timed-out start looks for it stops the supervisor through its handle before the error is passed on", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            // The lock is read once before the spawn, finding none, so it
            // turns unreadable only after.
            mkdirSync(harness.pidFile.path, { recursive: true });
            exitOnFirstSignal(harness.spawner.latest);

            const failure = await FailureCapture.rejection(async () => await pendingReport, QueueInstanceFileError);

            expect([failure.file, failure.path]).toEqual(["lock", harness.pidFile.path]);
            expect(harness.spawner.latest.killSignalsReceived).toEqual(["SIGTERM"]);
        });
    });

    describe("a start that does not become ready in time", () =>
    {
        test("a supervisor holding the lock is stopped through queue:stop's engine, never its handle, which stops the worker it recorded and removes the files", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness, { startOptions: startOptionsOf({ workers: 2 }) });

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([
                workerIn(1, WorkerSlotState.Running),
                workerIn(2, WorkerSlotState.Starting),
            ]));
            harness.signaller.script(SUPERVISOR_PID, { liveness: "dies-on-terminate" });
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "dies-on-terminate" });
            appendToCaptureLog(harness, "Worker 2 is still booting.\n");

            // Were the teardown to use the handle instead, the supervisor
            // exits at once, so the case fails on its assertions rather
            // than waiting out the handle's budget.
            exitOnFirstSignal(harness.spawner.latest);

            const report = expectOutcome(await pendingReport, "readiness-timed-out");

            expect(report.waitedMs).toBe(READINESS_TIMEOUT_MS);
            expect(report.readyWorkers).toBe(1);
            expect(report.totalWorkers).toBe(2);
            expect(report.stoppedEverything).toBe(true);
            expect(report.captureTail).toBe("Worker 2 is still booting.");
            expect(report.capturePath).toBe(harness.captureLog.path);
            expect(harness.signaller.terminatedPids).toEqual([SUPERVISOR_PID, FIRST_WORKER_PID]);
            expect(harness.spawner.latest.killSignalsReceived).toEqual([]);
            expect(existsSync(harness.pidFile.path)).toBe(false);
            expect(existsSync(harness.statusFile.path)).toBe(false);
        });

        test("a supervisor holding the lock that cannot be signalled is not confirmed stopped, and its files are kept", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Starting)]));
            harness.signaller.script(SUPERVISOR_PID, {
                liveness: "always-alive",
                terminateThrows: new Error("EPERM: operation not permitted"),
            });

            const report = expectOutcome(await pendingReport, "readiness-timed-out");

            expect(report.stoppedEverything).toBe(false);
            expect(report.readyWorkers).toBe(0);
            expect(harness.pidFile.read()).toBe(SUPERVISOR_PID);
            expect(harness.statusFile.read()).toMatchObject({ outcome: "read", snapshot: { pid: SUPERVISOR_PID } });
        });

        test("a supervisor that stops but leaves a worker running that cannot be stopped is not confirmed stopped, and its files are kept", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            harness.pidFile.write(SUPERVISOR_PID);
            harness.statusFile.write(ourSnapshotOf([workerIn(1, WorkerSlotState.Starting)], STALE_HEARTBEAT_AGE_MS));
            harness.signaller.script(SUPERVISOR_PID, { liveness: "dies-on-terminate" });
            harness.signaller.script(FIRST_WORKER_PID, { liveness: "always-alive" });

            const report = expectOutcome(await pendingReport, "readiness-timed-out");

            expect(report.stoppedEverything).toBe(false);
            expect(harness.signaller.terminatedPids).toEqual([SUPERVISOR_PID, FIRST_WORKER_PID]);
            expect(existsSync(harness.statusFile.path)).toBe(true);
        });

        test("a supervisor that has not written the lock has started no worker, and is stopped through its own handle with SIGTERM", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);

            exitOnFirstSignal(harness.spawner.latest);

            const report = expectOutcome(await pendingReport, "readiness-timed-out");

            expect(report.stoppedEverything).toBe(true);
            expect(report.readyWorkers).toBe(0);

            // The worker count is the one the start asked for, since no
            // snapshot was ever read to count from.
            expect(report.totalWorkers).toBe(1);
            expect(harness.spawner.latest.killSignalsReceived).toEqual(["SIGTERM"]);
            expect(harness.signaller.terminatedPids).toEqual([]);
        });

        test("one that ignores SIGTERM through its handle is SIGKILLed only once the fallback stop wait has passed, and confirmed stopped when it then exits", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);
            const supervisor = harness.spawner.latest;
            let signalsBeforeTheWaitEnded: readonly string[] = [];

            supervisor.onKillSignal = function answerSignal(signalName): void
            {
                if (signalName === "SIGKILL")
                {
                    supervisor.exitWith(137);

                    return;
                }

                // The launcher arms its wait right after SIGTERM, so the
                // clock is moved on once the wait exists.
                jest.useFakeTimers();
                queueMicrotask(async function passTheStopWait(): Promise<void>
                {
                    jest.advanceTimersByTime(DetachedQueueStopper.FALLBACK_WAIT_MS - 1);

                    // A wait that ended early would send SIGKILL only once
                    // the launcher's own continuations have run.
                    await settlePendingContinuations();
                    signalsBeforeTheWaitEnded = [...supervisor.killSignalsReceived];
                    jest.advanceTimersByTime(1);
                });
            };

            const report = expectOutcome(await pendingReport, "readiness-timed-out");

            jest.useRealTimers();

            expect(signalsBeforeTheWaitEnded).toEqual(["SIGTERM"]);
            expect(supervisor.killSignalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
            expect(report.stoppedEverything).toBe(true);
        });

        test("one that outlives SIGKILL's wait too is reported as not confirmed stopped", async () =>
        {
            const harness = createHarness();
            const pendingReport = launch(harness);
            const supervisor = harness.spawner.latest;

            supervisor.onKillSignal = function passEachWait(signalName): void
            {
                if (signalName === "SIGTERM")
                {
                    jest.useFakeTimers();
                }

                const waitMs = signalName === "SIGTERM" ? DetachedQueueStopper.FALLBACK_WAIT_MS : ProcessTerminator.FORCED_KILL_WAIT_MS;

                queueMicrotask(function passTheWait(): void
                {
                    jest.advanceTimersByTime(waitMs);
                });
            };

            const report = expectOutcome(await pendingReport, "readiness-timed-out");

            jest.useRealTimers();

            expect(supervisor.killSignalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
            expect(report.stoppedEverything).toBe(false);
        });
    });
});
