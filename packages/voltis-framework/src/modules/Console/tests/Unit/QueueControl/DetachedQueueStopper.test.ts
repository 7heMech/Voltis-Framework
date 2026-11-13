import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { DetachedQueueStopper } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import type { QueueStopReport } from "@voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueInstanceFileError } from "@voltis/modules/Queue/Errors/QueueInstanceFileError";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import { QueueSupervisor } from "@voltis/modules/Queue/Supervisor/QueueSupervisor";
import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";
import type { QueueStatusSnapshot, WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import type { TerminationOutcome } from "@voltis/modules/Server/Instance/ProcessTerminator";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScriptedProcessSignaller } from "@voltis/modules/Testing/Internal/Process/ScriptedProcessSignaller";
import { TestQueueSnapshots } from "@voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

/**
 * `queue:stop`'s engine. It sends SIGTERM to the supervisor `queue:start`
 * left running, waits, and sends SIGKILL only when a fresh heartbeat in the
 * status file vouches for the pid, since pids are reused. Once the
 * supervisor has gone, it stops any worker the supervisor could not, all at
 * once, and removes the instance files only when nothing they name is still
 * running, so `queue:status` keeps showing a worker that survived. With no
 * usable lock, the status file's pid stands for the supervisor only while
 * its heartbeat vouches for it. A status file it cannot read, or one that
 * names another supervisor, is never removed, and never reported as a
 * finished stop, since the workers it records were not checked.
 *
 * Every process here is scripted (`ScriptedProcessSignaller`), so no real
 * process is ever signalled, and the framework clock is frozen, so a
 * heartbeat's age is exact. The waits themselves run on real time
 * (`ProcessTerminator` polls every 150 ms), so each case gives the stop a
 * small budget, through the snapshot or `timeoutOverrideMs`. Two cases have
 * to wait out the stopper's own 5 s buffer, and one a worker's 2 s grace
 * after SIGKILL: those run behind `VOLTIS_TEST_SLOW`. The files kept for a
 * worker that survives also have a fast case, a worker sent SIGTERM only;
 * the buffer and the fallback wait can only be seen by waiting them out.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const FROZEN_NOW: Instant = Instant.fromIso("2026-11-12T10:00:00.000Z");
const SUPERVISOR_PID: number = TestQueueSnapshots.SUPERVISOR_PID;

/**
 * How long a heartbeat vouches for its pids: written out, rather than read
 * off the stopper, so the edge cases fail when the window moves.
 */
const FRESHNESS_WINDOW_MS: number = 40_000;

/**
 * A recorded stop budget short enough that a worker waiting it out keeps
 * the case fast.
 */
const SHORT_STOP_BUDGET_MS: number = 40;

/**
 * A wait for the supervisor short enough that a supervisor waiting it out
 * keeps the case fast.
 */
const SHORT_SUPERVISOR_WAIT_MS: number = 20;

/**
 * How long a fast case may take before a wait it should have skipped
 * counts as taken.
 */
const FAST_CASE_TIMEOUT_MS: number = 5_000;

/** The pids `TestQueueSnapshots` records for the workers in slots 1, 2 and 3. */
const WORKER_ONE_PID: number = TestQueueSnapshots.FIRST_WORKER_PID;
const WORKER_TWO_PID: number = TestQueueSnapshots.FIRST_WORKER_PID + 1;
const WORKER_THREE_PID: number = TestQueueSnapshots.FIRST_WORKER_PID + 2;

/**
 * A lock pid that no snapshot here records, for a status file left by
 * another supervisor.
 */
const OTHER_SUPERVISOR_PID: number = 111_111;

let basePath: string;
let pidFile: QueuePidFile;
let statusFile: QueueStatusFile;
let signaller: ScriptedProcessSignaller;

function createStopper(): DetachedQueueStopper
{
    return new DetachedQueueStopper({ basePath: basePath, signaller: signaller });
}

/**
 * A snapshot with `workerCount` running workers in slots from 1, the short
 * stop budget, its heartbeat `heartbeatAgeMs` old on the frozen clock, and
 * `overrides` over that.
 */
function snapshotOf(
    workerCount: number,
    overrides: Partial<QueueStatusSnapshot> = {},
    heartbeatAgeMs: number = 0
): QueueStatusSnapshot
{
    const workers: WorkerSlotSnapshot[] = Array.from({ length: workerCount }, (_, index) => TestQueueSnapshots.worker(index + 1));

    return TestQueueSnapshots.of({
        startOptions: { ...TestQueueSnapshots.START_OPTIONS, workers: overrides.workers?.length ?? workerCount },
        workers: workers,
        stopBudgetMs: SHORT_STOP_BUDGET_MS,
        ...overrides,
    }, heartbeatAgeMs);
}

/**
 * Writes the snapshot through the real status file, then reads it back, so
 * a case never tests the unreadable-file path by accident.
 */
function writeSnapshot(snapshot: QueueStatusSnapshot): void
{
    statusFile.write(snapshot);

    expect(statusFile.read().outcome).toBe("read");
}

/** The status file's text, so a case can show the stop left it as it was. */
function statusFileText(): string
{
    return readFileSync(statusFile.path, "utf-8");
}

const ACCOUNTED_FOR: QueueStopReport["statusFile"] = { standing: "accounted-for" };

function writeLock(pid: number = SUPERVISOR_PID): void
{
    pidFile.write(pid);
}

function writeRawFile(absolutePath: string, contents: string): void
{
    mkdirSync(dirname(absolutePath), { recursive: true });
    writeFileSync(absolutePath, contents, "utf-8");
}

function instanceFilesLeft(): { readonly lock: boolean; readonly status: boolean }
{
    return { lock: existsSync(pidFile.path), status: existsSync(statusFile.path) };
}

/**
 * The liveness checks the stopper made of the given pids, in the order it
 * made them.
 */
function checksOf(pids: readonly number[]): number[]
{
    return signaller.alivenessCheckedPids.filter((pid) => pids.includes(pid));
}

/** A report's worker pids and how each ended, in report order. */
function workerOutcomesOf(report: QueueStopReport): Array<{ readonly pid: number; readonly outcome: string }>
{
    return report.workers.map((worker) => ({ pid: worker.pid, outcome: worker.termination.outcome }));
}

describe("DetachedQueueStopper", () =>
{
    beforeEach(async () =>
    {
        basePath = await mkdtemp(joinPath(tmpdir(), "voltis-queue-stopper-"));
        pidFile = new QueuePidFile(basePath);
        statusFile = new QueueStatusFile(basePath);
        signaller = new ScriptedProcessSignaller();
        Clock.bind(new FrozenClock(FROZEN_NOW));
    });

    afterEach(async () =>
    {
        Clock.bind(new SystemClock());
        await rm(basePath, { recursive: true, force: true });
    });

    describe("its timings, read off the supervisor's own", () =>
    {
        test("a heartbeat vouches for its pids for three of the supervisor's missed 10 s beats plus 10 s of slack", () =>
        {
            expect(DetachedQueueStopper.HEARTBEAT_FRESHNESS_WINDOW_MS).toBe(QueueSupervisor.HEARTBEAT_INTERVAL_MS * 3 + 10_000);
            expect(DetachedQueueStopper.HEARTBEAT_FRESHNESS_WINDOW_MS).toBe(FRESHNESS_WINDOW_MS);
        });

        test("with no status file, the supervisor is waited for as long as an unreported worker's stop, a forced kill and the buffer", () =>
        {
            // The supervisor's own stop is at most a worker's budget plus the
            // wait for a kill, so a shorter fallback would SIGKILL a supervisor
            // still draining a worker that never reported its budget.
            expect(DetachedQueueStopper.FALLBACK_WAIT_MS).toBe(
                WorkerStopBudget.FALLBACK_MS + ProcessTerminator.FORCED_KILL_WAIT_MS + DetachedQueueStopper.STOP_BUDGET_BUFFER_MS
            );
            expect([DetachedQueueStopper.FALLBACK_WAIT_MS, DetachedQueueStopper.STOP_BUDGET_BUFFER_MS]).toEqual([72_000, 5_000]);
        });
    });

    describe("with no supervisor running", () =>
    {
        test("no instance files at all is not running, with nothing signalled and nothing reported as cleaned", async () =>
        {
            const report = await createStopper().stop();

            expect(report).toEqual({
                supervisorPid: null,
                supervisor: { outcome: "not-running" },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: ACCOUNTED_FOR,
            });
            expect([signaller.alivenessCheckedPids, signaller.terminatedPids, signaller.killedPids]).toEqual([[], [], []]);
        });

        test("a lock naming a pid that is not alive is a crashed supervisor's: checked, never signalled, and removed", async () =>
        {
            writeLock();

            const report = await createStopper().stop();

            expect(report).toEqual({
                supervisorPid: SUPERVISOR_PID,
                supervisor: { outcome: "not-running" },
                workers: [],
                cleanedStaleFiles: true,
                statusFile: ACCOUNTED_FOR,
            });
            expect(signaller.alivenessCheckedPids).toEqual([SUPERVISOR_PID]);
            expect([signaller.terminatedPids, signaller.killedPids]).toEqual([[], []]);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("a caller that saw the supervisor exit says so: its pid is taken as not running, never checked or signalled, though a process answers to it, and its recorded workers are still stopped", async () =>
        {
            // queue:start holds the spawned supervisor's handle, so it knows
            // the supervisor has exited even while the lock names its pid,
            // which another process may have been given since.
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" });
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-terminate" });

            const report = await createStopper().stop({ supervisorHasExited: true });

            expect(report.supervisor).toEqual({ outcome: "not-running" });
            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "exited" }]);
            expect(checksOf([SUPERVISOR_PID])).toEqual([]);
            expect(signaller.terminatedPids).toEqual([WORKER_ONE_PID]);
            expect(signaller.killedPids).toEqual([]);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("a status file left beside no lock, naming a supervisor that is not alive, is swept on its own, and reported as cleaned", async () =>
        {
            writeSnapshot(snapshotOf(1));

            const report = await createStopper().stop();

            expect(report).toMatchObject({ supervisorPid: SUPERVISOR_PID, supervisor: { outcome: "not-running" }, workers: [], cleanedStaleFiles: true });
            expect(signaller.terminatedPids).toEqual([]);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("recorded workers that are no longer alive, or slots with no worker, are neither signalled nor reported", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(3, {
                workers: [
                    TestQueueSnapshots.worker(1),
                    TestQueueSnapshots.worker(2, { pid: null, state: WorkerSlotState.Failing }),
                    TestQueueSnapshots.worker(3, { state: WorkerSlotState.Stopped }),
                ],
            }));
            signaller.script(WORKER_ONE_PID, { liveness: "dead-from-the-start" });

            const report = await createStopper().stop();

            expect(report.workers).toEqual([]);
            expect(checksOf([WORKER_ONE_PID, WORKER_TWO_PID, WORKER_THREE_PID])).toEqual([WORKER_ONE_PID, WORKER_THREE_PID]);
            expect([signaller.terminatedPids, signaller.killedPids]).toEqual([[], []]);
            expect(report.cleanedStaleFiles).toBe(true);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("a killed supervisor's live workers are all sent SIGTERM before the stop waits on any of them", async () =>
        {
            // A worker that ignores SIGTERM costs its whole stop budget. Sent
            // one after another, three such workers would cost three budgets;
            // sent together, they cost one. The SIGTERMs go out before stop()
            // first yields, so they are visible before it has settled.
            writeLock();
            writeSnapshot(snapshotOf(3));
            signaller
                .script(WORKER_ONE_PID, { liveness: "dies-on-kill" })
                .script(WORKER_TWO_PID, { liveness: "dies-on-kill" })
                .script(WORKER_THREE_PID, { liveness: "dies-on-kill" });

            const stopping = createStopper().stop();

            expect(signaller.terminatedPids).toEqual([WORKER_ONE_PID, WORKER_TWO_PID, WORKER_THREE_PID]);
            expect(signaller.killedPids).toEqual([]);

            const report = await stopping;

            expect(report.workers.map((worker) => worker.termination)).toEqual([
                { outcome: "exited", forced: true, waitedMs: expect.any(Number) },
                { outcome: "exited", forced: true, waitedMs: expect.any(Number) },
                { outcome: "exited", forced: true, waitedMs: expect.any(Number) },
            ]);
            expect([...signaller.killedPids].sort()).toEqual([WORKER_ONE_PID, WORKER_TWO_PID, WORKER_THREE_PID]);
            expect(signaller.terminatedPids).not.toContain(SUPERVISOR_PID);
            expect(report).toMatchObject({ supervisorPid: SUPERVISOR_PID, supervisor: { outcome: "not-running" }, cleanedStaleFiles: true });
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("a worker that outlived its supervisor is given its recorded stop budget to exit on SIGTERM before any SIGKILL", async () =>
        {
            // The recorded budget covers the worker's drain, so a worker still
            // finishing its job is let finish rather than killed at once.
            writeLock();
            writeSnapshot(snapshotOf(1, { stopBudgetMs: 2_000 }));
            signaller.script(WORKER_ONE_PID, { liveness: "always-alive" });

            const stopping = createStopper().stop();
            const workerExit = setTimeout(() => signaller.markDead(WORKER_ONE_PID), 30);
            const report = await stopping;

            clearTimeout(workerExit);
            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "exited" }]);
            expect(report.workers[0]!.termination).toMatchObject({ forced: false });
            expect(signaller.killedPids).toEqual([]);
        }, FAST_CASE_TIMEOUT_MS);

        test("a worker whose heartbeat is too old to vouch for it is sent SIGTERM only, and the files stay while it runs", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, {}, FRESHNESS_WINDOW_MS + 1));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop();

            expect(report.workers).toEqual([{ slot: 1, pid: WORKER_ONE_PID, termination: { outcome: "kill-withheld", waitedMs: expect.any(Number) } }]);
            expect(signaller.terminatedPids).toEqual([WORKER_ONE_PID]);
            expect(signaller.killedPids).toEqual([]);
            expect(report.cleanedStaleFiles).toBe(false);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        });

        test("with no lock beside a fresh status file whose supervisor is not alive, nothing ties the snapshot to this app's supervisor, so its workers get SIGTERM only", async () =>
        {
            writeSnapshot(snapshotOf(1));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop();

            expect(report).toMatchObject({ supervisorPid: SUPERVISOR_PID, supervisor: { outcome: "not-running" } });
            expect(checksOf([SUPERVISOR_PID])).toEqual([SUPERVISOR_PID]);
            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "kill-withheld" }]);
            expect(signaller.terminatedPids).toEqual([WORKER_ONE_PID]);
            expect(signaller.killedPids).toEqual([]);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: true });
        });

        test.each([
            ["an empty file", ""],
            ["text", "supervisor"],
            ["zero", "0"],
            ["a negative pid, which kill(2) would read as a process group", "-424242"],
            ["a pid past 2^53", "9007199254740993"],
            ["a pid in exponent notation", "4.24242e5"],
            ["a pid followed by an escape sequence", "424242\x1b[2J"],
        ])("a lock holding %s is no lock: the status file's supervisor, not alive, is not signalled, and its workers get SIGTERM only", async (_, rawLock) =>
        {
            writeRawFile(pidFile.path, rawLock);
            writeSnapshot(snapshotOf(1));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop();

            expect(report).toMatchObject({ supervisorPid: SUPERVISOR_PID, supervisor: { outcome: "not-running" } });
            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "kill-withheld" }]);
            expect(signaller.terminatedPids).toEqual([WORKER_ONE_PID]);
            expect(signaller.killedPids).toEqual([]);
        });

        // Regression: a status file naming another supervisor was removed with
        // the dead lock's files, without that supervisor's workers ever being
        // checked, so a worker it recorded was left running unreported.
        test("regression: a status file naming another supervisor's pid is left in place, its workers neither checked nor signalled, the dead lock removed, and the stop not reported as finished", async () =>
        {
            writeLock(OTHER_SUPERVISOR_PID);
            writeSnapshot(snapshotOf(1));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-terminate" });

            const textBefore = statusFileText();
            const report = await createStopper().stop();

            expect(report).toEqual({
                supervisorPid: OTHER_SUPERVISOR_PID,
                supervisor: { outcome: "not-running" },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: { standing: "names-another-supervisor", path: statusFile.path, pid: SUPERVISOR_PID },
            });
            expect(signaller.alivenessCheckedPids).toEqual([OTHER_SUPERVISOR_PID]);
            expect(signaller.terminatedPids).toEqual([]);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: true });
            expect(statusFileText()).toBe(textBefore);
        });

        test("a second stop then finds no lock, and the status file's own supervisor, not alive, has its workers stopped and the file swept", async () =>
        {
            writeLock(OTHER_SUPERVISOR_PID);
            writeSnapshot(snapshotOf(1));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-terminate" });

            await createStopper().stop();

            const secondReport = await createStopper().stop();

            expect(secondReport).toMatchObject({ supervisorPid: SUPERVISOR_PID, supervisor: { outcome: "not-running" }, statusFile: ACCOUNTED_FOR });
            expect(workerOutcomesOf(secondReport)).toEqual([{ pid: WORKER_ONE_PID, outcome: "exited" }]);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("a worker that cannot be signalled is reported with the reason, and the files stay, while the others are still stopped", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(2));
            signaller
                .script(WORKER_ONE_PID, { liveness: "always-alive", terminateThrows: new Error("EPERM: operation not permitted, kill") })
                .script(WORKER_TWO_PID, { liveness: "dies-on-terminate" });

            const report = await createStopper().stop();

            expect(report.workers).toEqual([
                { slot: 1, pid: WORKER_ONE_PID, termination: { outcome: "unsignallable", reason: "EPERM: operation not permitted, kill" } },
                { slot: 2, pid: WORKER_TWO_PID, termination: { outcome: "exited", forced: false, waitedMs: expect.any(Number) } },
            ]);
            expect(report.cleanedStaleFiles).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        });

        test("a worker that exits between its liveness check and its SIGTERM counts as gone, so the files are removed", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller.script(WORKER_ONE_PID, { liveness: "always-alive", terminateResult: "already-gone" });

            const report = await createStopper().stop();

            expect(report.workers).toEqual([{ slot: 1, pid: WORKER_ONE_PID, termination: { outcome: "already-gone" } }]);
            expect(report.cleanedStaleFiles).toBe(true);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("a pid recorded in two slots is stopped once, the second slot reading it as already gone, and the stop still ends", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(2, { workers: [TestQueueSnapshots.worker(1), TestQueueSnapshots.worker(2, { pid: WORKER_ONE_PID })] }));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-terminate" });

            const report = await createStopper().stop();

            expect(report.workers.map((worker) => [worker.slot, worker.pid, worker.termination.outcome])).toEqual([
                [1, WORKER_ONE_PID, "exited"],
                [2, WORKER_ONE_PID, "already-gone"],
            ]);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(true);
        });

        test.each([
            ["is not JSON", (snapshotText: string): string => snapshotText.slice(0, 40)],
            ["is empty", (): string => ""],
            ["records a stop budget past the timer ceiling", (snapshotText: string): string => snapshotText.replace(`"stopBudgetMs": ${SHORT_STOP_BUDGET_MS}`, "\"stopBudgetMs\": 1e21")],
            ["records a worker pid of -1, which kill(2) reads as every process", (snapshotText: string): string => snapshotText.replace(`"pid": ${WORKER_ONE_PID}`, "\"pid\": -1")],
            ["records a worker pid of 0, which kill(2) reads as this process group", (snapshotText: string): string => snapshotText.replace(`"pid": ${WORKER_ONE_PID}`, "\"pid\": 0")],
            ["records a worker pid past 2^53", (snapshotText: string): string => snapshotText.replace(`"pid": ${WORKER_ONE_PID}`, "\"pid\": 9007199254740993")],
            ["records a worker pid as text", (snapshotText: string): string => snapshotText.replace(`"pid": ${WORKER_ONE_PID}`, `"pid": "${WORKER_ONE_PID}"`)],
        ])("regression: a status file that %s is unreadable: no pid in it is signalled, both files are kept, and the stop is not reported as finished", async (_, corrupt) =>
        {
            // A file that could not be read used to read as a missing one,
            // and both were swept, so a worker the file recorded was left
            // running with no file left to show it.
            writeLock();
            writeSnapshot(snapshotOf(1));

            const corruptedText = corrupt(statusFileText());

            writeRawFile(statusFile.path, corruptedText);

            const reading = statusFile.read();

            if (reading.outcome !== "unreadable")
            {
                throw new Error(`The corrupted status file still reads: ${Bun.inspect(reading)}.`);
            }

            signaller.script(WORKER_ONE_PID, { liveness: "always-alive" });

            const report = await createStopper().stop();

            expect(report).toEqual({
                supervisorPid: SUPERVISOR_PID,
                supervisor: { outcome: "not-running" },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: { standing: "unreadable", path: statusFile.path, reason: reading.reason },
            });
            expect([signaller.terminatedPids, signaller.killedPids]).toEqual([[], []]);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
            expect(statusFileText()).toBe(corruptedText);
        });

        test("an unreadable status file beside no lock is kept too, with nothing signalled", async () =>
        {
            writeRawFile(statusFile.path, "{ \"pid\": ");

            const report = await createStopper().stop();

            expect(report).toEqual({
                supervisorPid: null,
                supervisor: { outcome: "not-running" },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: { standing: "unreadable", path: statusFile.path, reason: "its contents are not valid JSON" },
            });
            expect([signaller.alivenessCheckedPids, signaller.terminatedPids]).toEqual([[], []]);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: true });
        });

        test.each([
            ["the status file", (): string => statusFile.path],
            ["the lock", (): string => pidFile.path],
        ])("regression: a directory where %s should be fails the stop with QueueInstanceFileError naming the path, before any process is checked or signalled", async (_, pathOf) =>
        {
            // A directory failed the stop with a bare EISDIR naming no path.
            mkdirSync(pathOf(), { recursive: true });

            const failure = await FailureCapture.rejection(() => createStopper().stop(), QueueInstanceFileError);

            expect([failure.path, failure.problem]).toEqual([pathOf(), { problem: "not-a-file", found: "a directory" }]);
            expect([signaller.alivenessCheckedPids, signaller.terminatedPids, signaller.killedPids]).toEqual([[], [], []]);
        });
    });

    describe("the heartbeat vouching for the supervisor's pid", () =>
    {
        test.each([
            ["written now", 0],
            ["exactly at the edge of the window", FRESHNESS_WINDOW_MS],
            ["as far in the future as the window reaches", -FRESHNESS_WINDOW_MS],
        ])("a heartbeat %s vouches for the supervisor, so a supervisor that outlives the wait is sent SIGKILL", async (_, heartbeatAgeMs) =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, {}, heartbeatAgeMs));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor).toEqual({ outcome: "exited", forced: true, waitedMs: expect.any(Number) });
            expect(signaller.killedPids).toEqual([SUPERVISOR_PID]);
        });

        test.each([
            ["a millisecond past the window", FRESHNESS_WINDOW_MS + 1],
            ["an hour old", 3_600_000],
            ["a millisecond further in the future than the window", -(FRESHNESS_WINDOW_MS + 1)],
        ])("a heartbeat %s cannot vouch for the pid, so the supervisor is sent SIGTERM only", async (_, heartbeatAgeMs) =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, {}, heartbeatAgeMs));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor).toEqual({ outcome: "kill-withheld", waitedMs: expect.any(Number) });
            expect(signaller.killedPids).toEqual([]);
        });

        test.each([
            ["is not a time", "not a time"],
            ["is empty", ""],
            ["carries an escape sequence after the time", "2026-11-12T10:00:00.000Z\x1b[2J"],
        ])("a heartbeat that %s proves nothing, so the supervisor is sent SIGTERM only", async (_, heartbeatAt) =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, { heartbeatAt: heartbeatAt }));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor.outcome).toBe("kill-withheld");
            expect(signaller.killedPids).toEqual([]);
        });

        test("with no status file, nothing vouches for the lock's pid, so the supervisor is sent SIGTERM only", async () =>
        {
            writeLock();
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor.outcome).toBe("kill-withheld");
            expect(signaller.killedPids).toEqual([]);
        });

        test("a fresh status file of another supervisor vouches for nothing, and its own pid is never signalled", async () =>
        {
            writeLock(OTHER_SUPERVISOR_PID);
            writeSnapshot(snapshotOf(1));
            signaller.script(OTHER_SUPERVISOR_PID, { liveness: "dies-on-kill" }).script(SUPERVISOR_PID, { liveness: "always-alive" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report).toMatchObject({
                supervisorPid: OTHER_SUPERVISOR_PID,
                supervisor: { outcome: "kill-withheld" },
                workers: [],
                statusFile: { standing: "names-another-supervisor", pid: SUPERVISOR_PID },
            });
            expect(signaller.terminatedPids).toEqual([OTHER_SUPERVISOR_PID]);
            expect(signaller.killedPids).toEqual([]);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        });

        test("once the lock's supervisor has gone beside another supervisor's status file, only the lock is removed, and the status file is kept unread by any signal", async () =>
        {
            writeLock(OTHER_SUPERVISOR_PID);
            writeSnapshot(snapshotOf(1));
            signaller.script(OTHER_SUPERVISOR_PID, { liveness: "dies-on-terminate" }).script(WORKER_ONE_PID, { liveness: "always-alive" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor).toMatchObject({ outcome: "exited", forced: false });
            expect(report.statusFile).toEqual({ standing: "names-another-supervisor", path: statusFile.path, pid: SUPERVISOR_PID });
            expect(report.workers).toEqual([]);
            expect(checksOf([WORKER_ONE_PID])).toEqual([]);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: true });
        });

        test.each([
            ["at the edge of the window, so it is force-killed", FRESHNESS_WINDOW_MS, "exited"],
            ["a millisecond past it, so it is sent SIGTERM only", FRESHNESS_WINDOW_MS + 1, "kill-withheld"],
            ["as far in the future as the window reaches, so it is force-killed", -FRESHNESS_WINDOW_MS, "exited"],
            ["a millisecond further in the future, so it is sent SIGTERM only", -(FRESHNESS_WINDOW_MS + 1), "kill-withheld"],
        ])("the same heartbeat vouches for the workers: a worker of a dead supervisor whose heartbeat is %s", async (_, heartbeatAgeMs, expectedOutcome) =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, {}, heartbeatAgeMs));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop();

            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: expectedOutcome }]);
            expect(signaller.killedPids).toEqual(expectedOutcome === "exited" ? [WORKER_ONE_PID] : []);
        });

        test("the heartbeat is judged once, before the first signal, so a supervisor's long wait cannot stop its workers from being force-killed", async () =>
        {
            // A supervisor that has to be force-killed has used its whole wait,
            // which can be longer than the window. Judged again afterwards, the
            // heartbeat read before the SIGTERM would have gone stale, and a
            // worker the killed supervisor left running could never be
            // force-killed.
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" }).script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const stopping = createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            Clock.bind(new FrozenClock(Instant.fromEpochMilliseconds(FROZEN_NOW.toEpochMilliseconds() + 10 * 60_000)));

            const report = await stopping;

            expect(report.supervisor).toMatchObject({ outcome: "exited", forced: true });
            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "exited" }]);
            expect(signaller.killedPids).toEqual([SUPERVISOR_PID, WORKER_ONE_PID]);
        });
    });

    describe("the wait for the supervisor", () =>
    {
        test("timeoutOverrideMs replaces the recorded stop budget", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, { stopBudgetMs: 60_000 }));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor).toEqual({ outcome: "exited", forced: true, waitedMs: expect.any(Number) });
            expect((report.supervisor as { readonly waitedMs: number }).waitedMs).toBeLessThan(1_000);
        }, FAST_CASE_TIMEOUT_MS);

        test("timeoutOverrideMs replaces the fallback when no status file recorded a budget", async () =>
        {
            writeLock();
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor).toEqual({ outcome: "kill-withheld", waitedMs: expect.any(Number) });
            expect((report.supervisor as { readonly waitedMs: number }).waitedMs).toBeLessThan(1_000);
        }, FAST_CASE_TIMEOUT_MS);

        // Regression: --timeout limited the wait for the supervisor alone, so a
        // worker left behind still waited the whole recorded budget, which can
        // be minutes, however short a --timeout was asked for.
        test("regression: timeoutOverrideMs limits the wait for a worker that outlived the supervisor too, in place of the recorded budget", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, { stopBudgetMs: 60_000 }));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" }).script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });
            const workerTermination = report.workers[0]!.termination as { readonly outcome: string; readonly forced: boolean; readonly waitedMs: number };

            expect([workerTermination.outcome, workerTermination.forced]).toEqual(["exited", true]);
            expect(workerTermination.waitedMs).toBeLessThan(1_000);
            expect(signaller.killedPids).toEqual([SUPERVISOR_PID, WORKER_ONE_PID]);
        }, FAST_CASE_TIMEOUT_MS);

        test("timeoutOverrideMs limits a dead supervisor's leftover workers' wait as well", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, { stopBudgetMs: 60_000 }));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor).toEqual({ outcome: "not-running" });
            expect(report.workers[0]!.termination).toMatchObject({ outcome: "exited", forced: true });
            expect((report.workers[0]!.termination as { readonly waitedMs: number }).waitedMs).toBeLessThan(1_000);
        }, FAST_CASE_TIMEOUT_MS);

        test("without an override, a worker that outlived the supervisor waits its recorded budget", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, { stopBudgetMs: 300 }));
            signaller.script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop();
            const workerTermination = report.workers[0]!.termination as { readonly outcome: string; readonly waitedMs: number };

            expect(workerTermination.outcome).toBe("exited");
            expect(workerTermination.waitedMs).toBeGreaterThanOrEqual(300);
        }, FAST_CASE_TIMEOUT_MS);

        slowTest("without an override, the supervisor waits its recorded stop budget plus the buffer before SIGKILL", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, { stopBudgetMs: 100 }));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop();
            const supervisorTermination = report.supervisor as { readonly outcome: string; readonly forced: boolean; readonly waitedMs: number };

            expect([supervisorTermination.outcome, supervisorTermination.forced]).toEqual(["exited", true]);
            expect(supervisorTermination.waitedMs).toBeGreaterThanOrEqual(100 + DetachedQueueStopper.STOP_BUDGET_BUFFER_MS);
            expect(supervisorTermination.waitedMs).toBeLessThan(100 + DetachedQueueStopper.STOP_BUDGET_BUFFER_MS + 1_500);
        }, 15_000);

        slowTest("with no status file, the supervisor is waited for longer than the buffer alone, so one still draining is not cut short", async () =>
        {
            // Without a snapshot nothing vouches for the pid, so an expired
            // wait would end in kill-withheld. A supervisor exiting on its own
            // at 5.3 s shows the wait was longer than the 5 s buffer.
            writeLock();
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" });

            const stopping = createStopper().stop();
            const supervisorExit = setTimeout(() => signaller.markDead(SUPERVISOR_PID), DetachedQueueStopper.STOP_BUDGET_BUFFER_MS + 300);
            const report = await stopping;

            clearTimeout(supervisorExit);
            expect(report.supervisor).toMatchObject({ outcome: "exited", forced: false });
            expect(signaller.killedPids).toEqual([]);
        }, 15_000);
    });

    describe("once the supervisor has gone", () =>
    {
        test("a supervisor that stopped its own workers removed its status file, so its workers are left alone", async () =>
        {
            // The worker's pid is still alive here: the supervisor stopped the
            // worker, and the pid now belongs to an unrelated process. The
            // status file was there when the stop began, so the decision can
            // only be made once the supervisor has gone.
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" }).script(WORKER_ONE_PID, { liveness: "always-alive" });

            const stopping = createStopper().stop();

            expect(signaller.terminatedPids).toEqual([SUPERVISOR_PID]);
            statusFile.remove();
            pidFile.remove();
            signaller.markDead(SUPERVISOR_PID);

            const report = await stopping;

            expect(report).toEqual({
                supervisorPid: SUPERVISOR_PID,
                supervisor: { outcome: "exited", forced: false, waitedMs: expect.any(Number) },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: ACCOUNTED_FOR,
            });
            expect(checksOf([WORKER_ONE_PID])).toEqual([]);
            expect(signaller.terminatedPids).toEqual([SUPERVISOR_PID]);
        }, FAST_CASE_TIMEOUT_MS);

        test("a supervisor that was force-killed left its status file, so its recorded workers are stopped, all at once", async () =>
        {
            // Each worker ignores SIGTERM and costs its whole budget, so three
            // stopped in turn could not take less than three budgets. All
            // three are sent SIGTERM and checked once before any wait goes on.
            const workerStopBudgetMs = 250;

            writeLock();
            writeSnapshot(snapshotOf(3, { stopBudgetMs: workerStopBudgetMs }));
            signaller
                .script(SUPERVISOR_PID, { liveness: "dies-on-kill" })
                .script(WORKER_ONE_PID, { liveness: "dies-on-kill" })
                .script(WORKER_TWO_PID, { liveness: "dies-on-kill" })
                .script(WORKER_THREE_PID, { liveness: "dies-on-kill" });

            const startedAtMs = performance.now();
            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });
            const elapsedMs = performance.now() - startedAtMs;
            const workerPids = [WORKER_ONE_PID, WORKER_TWO_PID, WORKER_THREE_PID];

            expect(report.supervisor).toMatchObject({ outcome: "exited", forced: true });
            expect(workerOutcomesOf(report)).toEqual(workerPids.map((pid) => ({ pid: pid, outcome: "exited" })));
            expect(signaller.terminatedPids).toEqual([SUPERVISOR_PID, ...workerPids]);
            expect(checksOf(workerPids).slice(0, 6)).toEqual([...workerPids, ...workerPids]);
            expect(elapsedMs).toBeLessThan(workerStopBudgetMs * 3);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        }, FAST_CASE_TIMEOUT_MS);

        test("a supervisor that exited on SIGTERM but left its status file is taken to have left its workers, which are stopped", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-terminate" }).script(WORKER_ONE_PID, { liveness: "dies-on-terminate" });

            const report = await createStopper().stop();

            expect(report.supervisor).toMatchObject({ outcome: "exited", forced: false });
            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "exited" }]);
            expect(report.cleanedStaleFiles).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("a supervisor gone between its liveness check and its SIGTERM counts as gone, and its recorded workers are still stopped", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller
                .script(SUPERVISOR_PID, { liveness: "always-alive", terminateResult: "already-gone" })
                .script(WORKER_ONE_PID, { liveness: "dies-on-terminate" });

            const report = await createStopper().stop();

            expect(report.supervisor).toEqual({ outcome: "already-gone" });
            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "exited" }]);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test("a supervisor that kept its files for a worker that survived its SIGKILL has that worker tried again, and the files go once it stops", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(2, {
                workers: [
                    TestQueueSnapshots.worker(1, { pid: null, state: WorkerSlotState.Stopped }),
                    TestQueueSnapshots.worker(2, { state: WorkerSlotState.Stopping }),
                ],
            }));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-terminate" }).script(WORKER_TWO_PID, { liveness: "dies-on-terminate" });

            const report = await createStopper().stop();

            expect(report.workers).toEqual([{ slot: 2, pid: WORKER_TWO_PID, termination: { outcome: "exited", forced: false, waitedMs: expect.any(Number) } }]);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(true);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        slowTest("a worker that survives SIGKILL again keeps the files, so queue:status still shows it", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-terminate" }).script(WORKER_ONE_PID, { liveness: "always-alive" });

            const report = await createStopper().stop();

            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "survived-kill" }]);
            expect(signaller.killedPids).toEqual([WORKER_ONE_PID]);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        }, 10_000);

        test("the workers stopped are the ones read before the first signal, not the ones a later write of the status file names", async () =>
        {
            // A stopping supervisor rewrites its status file as its workers
            // exit. The pids it may signal are fixed before the SIGTERM, so a
            // pid written afterwards is never signalled on the file's word.
            const laterPid = 999_999;

            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller
                .script(SUPERVISOR_PID, { liveness: "always-alive" })
                .script(WORKER_ONE_PID, { liveness: "dies-on-terminate" })
                .script(laterPid, { liveness: "always-alive" });

            const stopping = createStopper().stop();

            writeSnapshot(snapshotOf(1, { workers: [TestQueueSnapshots.worker(1, { pid: laterPid })] }));
            signaller.markDead(SUPERVISOR_PID);

            const report = await stopping;

            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "exited" }]);
            expect(checksOf([laterPid])).toEqual([]);
            expect(signaller.terminatedPids).toEqual([SUPERVISOR_PID, WORKER_ONE_PID]);
        }, FAST_CASE_TIMEOUT_MS);
    });

    describe("a supervisor that may still be running", () =>
    {
        test("one that outlives SIGTERM unvouched for is reported, and its workers are not touched while it may still be stopping them", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1, {}, FRESHNESS_WINDOW_MS + 1));
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" }).script(WORKER_ONE_PID, { liveness: "always-alive" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report).toEqual({
                supervisorPid: SUPERVISOR_PID,
                supervisor: { outcome: "kill-withheld", waitedMs: expect.any(Number) },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: ACCOUNTED_FOR,
            });
            expect(checksOf([WORKER_ONE_PID])).toEqual([]);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        });

        test("one that cannot be sent SIGTERM is reported with the reason, and nothing else is signalled", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller
                .script(SUPERVISOR_PID, { liveness: "always-alive", terminateThrows: new Error("EPERM: operation not permitted, kill") })
                .script(WORKER_ONE_PID, { liveness: "always-alive" });

            const report = await createStopper().stop();

            expect(report).toEqual({
                supervisorPid: SUPERVISOR_PID,
                supervisor: { outcome: "unsignallable", reason: "EPERM: operation not permitted, kill" },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: ACCOUNTED_FOR,
            });
            expect([signaller.terminatedPids, signaller.killedPids]).toEqual([[SUPERVISOR_PID], []]);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        });

        test("one whose SIGKILL fails after the wait is reported with the reason, and its files stay", async () =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive", killThrows: new Error("EPERM: operation not permitted, kill") });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor).toEqual({ outcome: "unsignallable", reason: "EPERM: operation not permitted, kill" });
            expect(signaller.killedPids).toEqual([SUPERVISOR_PID]);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        });
    });

    describe("with no usable lock, beside a status file naming a running process", () =>
    {
        // Regression: with no usable lock the status file's own pid was never
        // checked, so its workers were sent SIGTERM while their live
        // supervisor replaced them, the files were removed, and the
        // supervisor was left running, unreported.
        test("regression: a fresh heartbeat vouches for its pid as the supervisor's, which is stopped first, SIGKILL allowed, its workers left to it", async () =>
        {
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" }).script(WORKER_ONE_PID, { liveness: "always-alive" });

            const stopping = createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(signaller.terminatedPids).toEqual([SUPERVISOR_PID]);

            // The supervisor stops its own worker and removes its file.
            statusFile.remove();

            const report = await stopping;

            expect(report).toEqual({
                supervisorPid: SUPERVISOR_PID,
                supervisor: { outcome: "exited", forced: true, waitedMs: expect.any(Number) },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: ACCOUNTED_FOR,
            });
            expect(signaller.killedPids).toEqual([SUPERVISOR_PID]);
            expect(checksOf([WORKER_ONE_PID])).toEqual([]);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(true);
        }, FAST_CASE_TIMEOUT_MS);

        test("a supervisor found through its fresh status file that leaves the file behind has its recorded workers stopped by the usual rule, SIGKILL allowed, and both files removed", async () =>
        {
            writeRawFile(pidFile.path, "not a pid\n");
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-terminate" }).script(WORKER_ONE_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop();

            expect(report.supervisorPid).toBe(SUPERVISOR_PID);
            expect(report.supervisor).toMatchObject({ outcome: "exited", forced: false });
            expect(workerOutcomesOf(report)).toEqual([{ pid: WORKER_ONE_PID, outcome: "exited" }]);
            expect(signaller.terminatedPids).toEqual([SUPERVISOR_PID, WORKER_ONE_PID]);
            expect(signaller.killedPids).toEqual([WORKER_ONE_PID]);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: false });
        });

        test.each([
            ["a millisecond past the window", FRESHNESS_WINDOW_MS + 1],
            ["an hour old", 3_600_000],
            ["further in the future than the window reaches", -(FRESHNESS_WINDOW_MS + 1)],
        ])("a heartbeat %s cannot vouch that the pid is still the supervisor's: nothing is signalled, neither it nor its workers, and both files are kept", async (_, heartbeatAgeMs) =>
        {
            writeSnapshot(snapshotOf(2, {}, heartbeatAgeMs));
            signaller
                .script(SUPERVISOR_PID, { liveness: "always-alive" })
                .script(WORKER_ONE_PID, { liveness: "always-alive" })
                .script(WORKER_TWO_PID, { liveness: "always-alive" });

            const textBefore = statusFileText();
            const report = await createStopper().stop();

            expect(report).toEqual({
                supervisorPid: SUPERVISOR_PID,
                supervisor: { outcome: "not-signalled" },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: ACCOUNTED_FOR,
            });
            expect([signaller.terminatedPids, signaller.killedPids]).toEqual([[], []]);
            expect(checksOf([WORKER_ONE_PID, WORKER_TWO_PID])).toEqual([]);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: false, status: true });
            expect(statusFileText()).toBe(textBefore);
        });

        test("a heartbeat that is not a time proves nothing either, so nothing is signalled", async () =>
        {
            writeSnapshot(snapshotOf(1, { heartbeatAt: "not a time" }));
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" });

            const report = await createStopper().stop();

            expect(report.supervisor).toEqual({ outcome: "not-signalled" });
            expect(signaller.terminatedPids).toEqual([]);
        });

        test("a caller that saw its supervisor exit gets no supervisor signalled, though the status file's pid answers and its heartbeat is fresh", async () =>
        {
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" }).script(WORKER_ONE_PID, { liveness: "dies-on-terminate" });

            const report = await createStopper().stop({ supervisorHasExited: true });

            expect(report.supervisor).toEqual({ outcome: "not-running" });
            expect(signaller.terminatedPids).toEqual([WORKER_ONE_PID]);
            expect(signaller.killedPids).toEqual([]);
        });
    });

    describe("a status file that cannot be read beside a running supervisor", () =>
    {
        test("the supervisor is sent SIGTERM only, since nothing vouches for its pid, and a supervisor that then removes its own file leaves a finished stop", async () =>
        {
            writeLock();
            writeRawFile(statusFile.path, "{ \"pid\": ");
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" });

            const stopping = createStopper().stop();

            expect(signaller.terminatedPids).toEqual([SUPERVISOR_PID]);
            statusFile.remove();
            pidFile.remove();
            signaller.markDead(SUPERVISOR_PID);

            const report = await stopping;

            expect(report.supervisor).toMatchObject({ outcome: "exited", forced: false });
            expect(report.statusFile).toEqual(ACCOUNTED_FOR);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(true);
        }, FAST_CASE_TIMEOUT_MS);

        test("a supervisor that exits leaving the file still unreadable leaves the stop unconfirmed, with both files kept", async () =>
        {
            writeLock();
            writeRawFile(statusFile.path, "{ \"pid\": ");
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-terminate" });

            const report = await createStopper().stop();

            expect(report).toEqual({
                supervisorPid: SUPERVISOR_PID,
                supervisor: { outcome: "exited", forced: false, waitedMs: expect.any(Number) },
                workers: [],
                cleanedStaleFiles: false,
                statusFile: { standing: "unreadable", path: statusFile.path, reason: "its contents are not valid JSON" },
            });
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        });

        test("one that outlives SIGTERM is reported beside the file it could not read, and nothing more is signalled", async () =>
        {
            writeLock();
            writeRawFile(statusFile.path, "{ \"pid\": ");
            signaller.script(SUPERVISOR_PID, { liveness: "dies-on-kill" });

            const report = await createStopper().stop({ timeoutOverrideMs: SHORT_SUPERVISOR_WAIT_MS });

            expect(report.supervisor).toEqual({ outcome: "kill-withheld", waitedMs: expect.any(Number) });
            expect(report.statusFile).toMatchObject({ standing: "unreadable" });
            expect(signaller.killedPids).toEqual([]);
        });
    });

    describe("timeoutOverrideMs, judged before anything is read or signalled", () =>
    {
        // Regression: the override was passed on unchecked, so NaN made the
        // wait never end and a fraction or a negative number end it at once.
        test.each([
            ["0, which --timeout refuses too", 0],
            ["a negative wait", -1],
            ["a fraction of a millisecond", 1.5],
            ["NaN, which would never end the wait", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["2^53, past the safe integers", 2 ** 53],
        ])("regression: %s is refused with a RangeError naming it, before any file is touched or process signalled", async (_, timeoutOverrideMs) =>
        {
            writeLock();
            writeSnapshot(snapshotOf(1));
            signaller.script(SUPERVISOR_PID, { liveness: "always-alive" });

            const failure = await FailureCapture.rejection(() => createStopper().stop({ timeoutOverrideMs: timeoutOverrideMs }), RangeError);

            expect(failure.message).toBe(`timeoutOverrideMs must be a positive safe integer of milliseconds, got ${timeoutOverrideMs}.`);
            expect([signaller.alivenessCheckedPids, signaller.terminatedPids, signaller.killedPids]).toEqual([[], [], []]);
            expect(instanceFilesLeft()).toEqual({ lock: true, status: true });
        });

        // Each wait is polled in short steps rather than armed as one timer,
        // so a wait past the longest a timer can arm is taken as it is.
        test("1, and a wait past the longest a timer can arm, are taken", async () =>
        {
            for (const timeoutOverrideMs of [1, PromiseSettlement.MAX_WINDOW_MS + 1, Number.MAX_SAFE_INTEGER])
            {
                const report = await createStopper().stop({ timeoutOverrideMs: timeoutOverrideMs });

                expect(report.supervisor).toEqual({ outcome: "not-running" });
            }
        });
    });

    describe("hasGone() and isFullyStopped()", () =>
    {
        const goneOutcomes: ReadonlyArray<readonly [string, TerminationOutcome]> = [
            ["already-gone", { outcome: "already-gone" }],
            ["exited after SIGTERM", { outcome: "exited", forced: false, waitedMs: 10 }],
            ["exited after SIGKILL", { outcome: "exited", forced: true, waitedMs: 10 }],
        ];
        const survivingOutcomes: ReadonlyArray<readonly [string, TerminationOutcome]> = [
            ["kill-withheld", { outcome: "kill-withheld", waitedMs: 10 }],
            ["survived-kill", { outcome: "survived-kill", waitedMs: 10 }],
            ["unsignallable", { outcome: "unsignallable", reason: "EPERM" }],
        ];

        function reportOf(supervisor: QueueStopReport["supervisor"], workerTerminations: readonly TerminationOutcome[]): QueueStopReport
        {
            return {
                supervisorPid: SUPERVISOR_PID,
                supervisor: supervisor,
                workers: workerTerminations.map((termination, index) => ({ slot: index + 1, pid: WORKER_ONE_PID + index, termination: termination })),
                cleanedStaleFiles: false,
                statusFile: ACCOUNTED_FOR,
            };
        }

        test.each(goneOutcomes)("a process %s has gone", (_, termination) =>
        {
            expect(DetachedQueueStopper.hasGone(termination)).toBe(true);
        });

        test.each(survivingOutcomes)("a process that ended %s may still be running", (_, termination) =>
        {
            expect(DetachedQueueStopper.hasGone(termination)).toBe(false);
        });

        test("a supervisor that was not running, with no workers left, is fully stopped", () =>
        {
            expect(DetachedQueueStopper.isFullyStopped(reportOf({ outcome: "not-running" }, []))).toBe(true);
        });

        test.each(goneOutcomes)("a supervisor that %s, with every worker gone, is fully stopped", (_, termination) =>
        {
            expect(DetachedQueueStopper.isFullyStopped(reportOf(termination, []))).toBe(true);
            expect(DetachedQueueStopper.isFullyStopped(reportOf(termination, goneOutcomes.map(([, workerTermination]) => workerTermination)))).toBe(true);
        });

        test.each(survivingOutcomes)("a supervisor that ended %s is not fully stopped", (_, termination) =>
        {
            expect(DetachedQueueStopper.isFullyStopped(reportOf(termination, []))).toBe(false);
        });

        test.each(survivingOutcomes)("one worker that ended %s among stopped ones leaves the queue not fully stopped", (_, termination) =>
        {
            const workers = [{ outcome: "exited", forced: false, waitedMs: 10 } as const, termination];

            expect(DetachedQueueStopper.isFullyStopped(reportOf({ outcome: "not-running" }, workers))).toBe(false);
            expect(DetachedQueueStopper.isFullyStopped(reportOf({ outcome: "exited", forced: true, waitedMs: 10 }, workers))).toBe(false);
        });

        test("a supervisor the stop did not signal, since nothing vouched for its pid, is not fully stopped, nor known to have gone", () =>
        {
            const report = reportOf({ outcome: "not-signalled" }, []);

            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
            expect(DetachedQueueStopper.hasSupervisorGone(report)).toBe(false);
        });

        test.each([
            ["could not be read", { standing: "unreadable", path: "/srv/app/storage/framework/queue.status.json", reason: "its contents are not valid JSON" } as const],
            ["names another supervisor", { standing: "names-another-supervisor", path: "/srv/app/storage/framework/queue.status.json", pid: 111_111 } as const],
        ])("a status file that %s leaves the queue not fully stopped, though the supervisor has gone and no worker was left", (_, statusFileStanding) =>
        {
            const report: QueueStopReport = { ...reportOf({ outcome: "not-running" }, []), statusFile: statusFileStanding };

            expect(DetachedQueueStopper.hasSupervisorGone(report)).toBe(true);
            expect(DetachedQueueStopper.isFullyStopped(report)).toBe(false);
        });
    });
});
