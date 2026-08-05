import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, closeSync, existsSync, mkdirSync, writeFileSync, writeSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { DetachedProcessSpawner } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import type { DetachedSpawnOptions, SpawnedDetachedProcess } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import { DetachedServerLauncher } from "@voltis/modules/Console/ServerControl/DetachedServerLauncher";
import type { ResolvedServerEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";
import { ServerCaptureLog } from "@voltis/modules/Console/ServerControl/ServerCaptureLog";
import { ServerHttpProbe } from "@voltis/modules/Console/ServerControl/ServerHttpProbe";
import type { ServerProbeResult } from "@voltis/modules/Console/ServerControl/ServerHttpProbe";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

// The no-response readiness-timeout case genuinely elapses the
// launcher's fixed TERMINATE_WAIT_MS (5s) + FORCED_KILL_WAIT_MS (2s)
// — production constants with no injection seam — so it runs behind
// `VOLTIS_TEST_SLOW=true` (the `test:all:slow` script). The fast
// variant of the same branch (child exits promptly after SIGTERM)
// stays in the default suite.
const slowTest = test.skipIf(slowTestsEnabled() === false);
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "@voltis/modules/Server/Instance/ServerStatusFile";

/**
 * Harness model: the pid file, status file, and capture log are the REAL
 * classes operating on a per-test temp root, while the three process
 * seams (spawner, HTTP probe, signaller) are scripted fakes — so no test
 * ever spawns, signals, or fetches anything real. The test itself plays
 * the child's role by writing the pid/status/capture files a booting
 * server would write.
 */

const FAKE_CHILD_PID = 43_210;

type KillSignalName = "SIGTERM" | "SIGKILL";

/**
 * Records every spawn request, kill signal, and unref call, and hands
 * back a scripted child whose `exited` promise the test settles (or
 * never settles) on demand. Supports one spawn per instance — each
 * test performs a single launch.
 */
class FakeDetachedProcessSpawner extends DetachedProcessSpawner
{
    public readonly spawnCalls: DetachedSpawnOptions[] = [];
    public readonly killSignalsReceived: KillSignalName[] = [];
    public unrefCallCount: number = 0;
    public onKillSignal: ((signalName: KillSignalName) => void) | null = null;

    private readonly childPid: number;
    private settleExitWithCode: ((exitCode: number) => void) | null = null;
    private settleExitWithRejection: ((reason: Error) => void) | null = null;

    public constructor(childPid: number)
    {
        super();
        this.childPid = childPid;
    }

    public override spawn(options: DetachedSpawnOptions): SpawnedDetachedProcess
    {
        this.spawnCalls.push(options);

        const exitPromise = new Promise<number>((resolve, reject) =>
        {
            this.settleExitWithCode = resolve;
            this.settleExitWithRejection = reject;
        });

        return {
            pid: this.childPid,
            exited: exitPromise,
            unref: () =>
            {
                this.unrefCallCount += 1;
            },
            kill: (signalName: KillSignalName) =>
            {
                this.killSignalsReceived.push(signalName);
                this.onKillSignal?.(signalName);
            },
        };
    }

    public resolveChildExit(exitCode: number): void
    {
        if (this.settleExitWithCode === null)
        {
            throw new Error("resolveChildExit called before any spawn happened");
        }

        this.settleExitWithCode(exitCode);
    }

    public rejectChildExit(reason: Error): void
    {
        if (this.settleExitWithRejection === null)
        {
            throw new Error("rejectChildExit called before any spawn happened");
        }

        this.settleExitWithRejection(reason);
    }
}

/** A spawner that always fails — for the fd-cleanup-on-failure path. */
class ThrowingDetachedProcessSpawner extends DetachedProcessSpawner
{
    public spawnAttemptCount: number = 0;

    private readonly errorToThrow: Error;

    public constructor(errorToThrow: Error)
    {
        super();
        this.errorToThrow = errorToThrow;
    }

    public override spawn(_options: DetachedSpawnOptions): SpawnedDetachedProcess
    {
        this.spawnAttemptCount += 1;
        throw this.errorToThrow;
    }
}

/** Scripted liveness — a pid is alive only when a test enrols it. */
class FakeProcessSignaller extends ProcessSignaller
{
    public readonly livenessChecks: number[] = [];
    public readonly alivePids: Set<number> = new Set();

    public override isAlive(pid: number): boolean
    {
        this.livenessChecks.push(pid);

        return this.alivePids.has(pid);
    }
}

/** Records probed urls and answers with one scripted result. */
class FakeServerHttpProbe extends ServerHttpProbe
{
    public readonly probedUrls: string[] = [];
    public scriptedResult: ServerProbeResult = { outcome: "responded", statusCode: 200, latencyMs: 7 };

    public override async probe(serverUrl: string): Promise<ServerProbeResult>
    {
        this.probedUrls.push(serverUrl);

        return this.scriptedResult;
    }
}

type LauncherHarness = {
    readonly launcher: DetachedServerLauncher;
    readonly spawner: FakeDetachedProcessSpawner;
    readonly probe: FakeServerHttpProbe;
    readonly signaller: FakeProcessSignaller;
    readonly pidFile: ServerPidFile;
    readonly statusFile: ServerStatusFile;
    readonly captureLog: ServerCaptureLog;
};

let tempRoot: string;

function createHarness(): LauncherHarness
{
    const spawner = new FakeDetachedProcessSpawner(FAKE_CHILD_PID);
    const probe = new FakeServerHttpProbe();
    const signaller = new FakeProcessSignaller();
    const pidFile = new ServerPidFile(tempRoot);
    const statusFile = new ServerStatusFile(tempRoot);
    const captureLog = new ServerCaptureLog(tempRoot);

    const launcher = new DetachedServerLauncher({
        basePath: tempRoot,
        pidFile: pidFile,
        statusFile: statusFile,
        signaller: signaller,
        spawner: spawner,
        probe: probe,
        captureLog: captureLog,
    });

    return {
        launcher: launcher,
        spawner: spawner,
        probe: probe,
        signaller: signaller,
        pidFile: pidFile,
        statusFile: statusFile,
        captureLog: captureLog,
    };
}

function writeEntryFile(): ResolvedServerEntry
{
    const absolutePath = joinPath(tempRoot, "main.ts");

    writeFileSync(absolutePath, "// server entry stub for launcher tests\n", "utf-8");

    return { absolutePath: absolutePath, relativePath: "main.ts" };
}

function buildStatusSnapshot(overrides: Partial<ServerStatusSnapshot>): ServerStatusSnapshot
{
    return {
        pid: FAKE_CHILD_PID,
        startedAt: "2026-08-05T10:00:00.000Z",
        heartbeatAt: "2026-08-05T10:00:05.000Z",
        hostname: "127.0.0.1",
        port: 8123,
        url: "http://127.0.0.1:8123",
        appName: "launcher-fixture-app",
        environment: "testing",
        requestsServed: 0,
        activeRequests: 0,
        resolvedShutdownTimeoutMs: 10_000,
        entry: "main.ts",
        logFiles: ["/var/log/voltis/app.log"],
        ...overrides,
    };
}

function preSeedCaptureLog(captureLog: ServerCaptureLog, contents: string): void
{
    mkdirSync(dirname(captureLog.path), { recursive: true });
    writeFileSync(captureLog.path, contents, "utf-8");
}

describe("DetachedServerLauncher", () => {
    beforeEach(async () => {
        tempRoot = await mkdtemp(joinPath(tmpdir(), "voltis-detached-launcher-"));
    });

    afterEach(async () => {
        await rm(tempRoot, { recursive: true, force: true });
    });

    describe("pre-flight refusals", () => {
        test("a missing entry file reports entry-missing with the attempted absolute path and never invokes the spawner", async () => {
            const harness = createHarness();
            const missingEntry: ResolvedServerEntry = {
                absolutePath: joinPath(tempRoot, "dist", "main.compiled.js"),
                relativePath: "dist/main.compiled.js",
            };

            const report = await harness.launcher.launch({ entry: missingEntry, readinessTimeoutMs: 400 });

            expect(report.outcome).toBe("entry-missing");

            if (report.outcome !== "entry-missing")
            {
                throw new Error("unreachable");
            }

            expect(report.attemptedPath).toBe(missingEntry.absolutePath);
            expect(harness.spawner.spawnCalls).toHaveLength(0);
        });

        test("a pid file whose pid the signaller reports alive refuses with already-running, that pid, and no spawn — the lock file is left in place", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();

            harness.pidFile.write(55_555);
            harness.signaller.alivePids.add(55_555);

            const report = await harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            expect(report.outcome).toBe("already-running");

            if (report.outcome !== "already-running")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(55_555);
            expect(harness.signaller.livenessChecks).toEqual([55_555]);
            expect(harness.spawner.spawnCalls).toHaveLength(0);
            expect(harness.pidFile.read()).toBe(55_555);
        });

        test("a stale pid file whose process is dead does not block the launch — the liveness cross-check lets the spawn proceed", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();

            // Present in the pid file, absent from the signaller's alive
            // set — the crash-leftover shape the liveness check exists for.
            harness.pidFile.write(77_777);

            const launchPromise = harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            harness.statusFile.write(buildStatusSnapshot({ pid: FAKE_CHILD_PID }));

            const report = await launchPromise;

            expect(report.outcome).toBe("started");
            expect(harness.signaller.livenessChecks).toEqual([77_777]);
            expect(harness.spawner.spawnCalls).toHaveLength(1);
        });
    });

    describe("successful launch", () => {
        test("a status snapshot published under the spawned child's pid completes as started, carrying the snapshot's url and log files, the probe's verbatim result, and every instance-file path", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();

            // Any HTTP status counts as responding — a 404 from a fresh
            // app's `/` must pass through untouched, not be reinterpreted.
            harness.probe.scriptedResult = { outcome: "responded", statusCode: 404, latencyMs: 12 };

            const launchPromise = harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            // The child publishes its record: emoji in appName and log
            // paths pins the UTF-8 round-trip through the status file.
            harness.statusFile.write(buildStatusSnapshot({
                pid: FAKE_CHILD_PID,
                url: "http://127.0.0.1:8123",
                appName: "café-app \u{1F642}",
                logFiles: ["/var/log/voltis/app \u{1F642}.log", "/var/log/voltis/framework.log"],
            }));

            const report = await launchPromise;

            expect(report.outcome).toBe("started");

            if (report.outcome !== "started")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(FAKE_CHILD_PID);
            expect(report.url).toBe("http://127.0.0.1:8123");
            expect(report.entryRelativePath).toBe("main.ts");
            expect(report.probe).toBe(harness.probe.scriptedResult);
            expect(report.capturePath).toBe(harness.captureLog.path);
            expect(report.pidFilePath).toBe(harness.pidFile.path);
            expect(report.statusFilePath).toBe(harness.statusFile.path);
            expect(report.logFiles).toEqual(["/var/log/voltis/app \u{1F642}.log", "/var/log/voltis/framework.log"]);
            expect(harness.probe.probedUrls).toEqual(["http://127.0.0.1:8123"]);
            expect(harness.spawner.unrefCallCount).toBe(1);
        });

        test("the spawn request is exactly bun running the absolute entry with serve --detached --no-ansi, from the base path, with a real capture fd", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();

            const launchPromise = harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            harness.statusFile.write(buildStatusSnapshot({ pid: FAKE_CHILD_PID }));

            await launchPromise;

            expect(harness.spawner.spawnCalls).toHaveLength(1);

            const spawnOptions = harness.spawner.spawnCalls[0];

            expect(spawnOptions?.argumentVector).toEqual(["bun", entry.absolutePath, "serve", "--detached", "--no-ansi"]);
            expect(spawnOptions?.workingDirectory).toBe(tempRoot);
            expect(spawnOptions?.stdioFileDescriptor).toBeGreaterThanOrEqual(0);
        });
    });

    describe("readiness cross-check against stale snapshots", () => {
        test("a pre-existing status snapshot under a different pid never satisfies readiness — the launch times out, probes nothing, and leaves the foreign snapshot alone", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();
            const stalePid = FAKE_CHILD_PID + 5_000;

            harness.statusFile.write(buildStatusSnapshot({
                pid: stalePid,
                url: "http://127.0.0.1:9999",
            }));

            // Script the child to die on SIGTERM so the terminate sweep
            // settles immediately — the assertion is about the readiness
            // loop, not the sweep.
            harness.spawner.onKillSignal = (signalName) =>
            {
                if (signalName === "SIGTERM")
                {
                    harness.spawner.resolveChildExit(0);
                }
            };

            const report = await harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            expect(report.outcome).toBe("readiness-timed-out");
            expect(harness.probe.probedUrls).toEqual([]);
            expect(harness.statusFile.read()?.pid).toBe(stalePid);
        });
    });

    describe("boot failure", () => {
        test("a child that exits code 1 during boot reports boot-failed with that code, tails only output from this launch, and removes the pid file the child wrote", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();

            // The emoji makes the pre-seed's byte length (19) differ from
            // its UTF-16 length (17), so a tail offset that confused the
            // two measures would leak old bytes into the report.
            preSeedCaptureLog(harness.captureLog, "old run noise \u{1F642}\n");

            const launchPromise = harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            appendFileSync(harness.captureLog.path, "FATAL: boot exploded before bind\n", "utf-8");
            harness.pidFile.write(FAKE_CHILD_PID);
            harness.spawner.resolveChildExit(1);

            const report = await launchPromise;

            expect(report.outcome).toBe("boot-failed");

            if (report.outcome !== "boot-failed")
            {
                throw new Error("unreachable");
            }

            expect(report.exitCode).toBe(1);
            expect(report.captureTail).toContain("FATAL: boot exploded before bind");
            expect(report.captureTail).not.toContain("old run noise");
            expect(report.capturePath).toBe(harness.captureLog.path);
            expect(existsSync(harness.pidFile.path)).toBe(false);
        });

        test("boot-failed cleanup is ownership-scoped — a pid file and status snapshot recorded under a foreign pid survive untouched", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();
            const foreignPid = FAKE_CHILD_PID + 1_000;

            const launchPromise = harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            harness.pidFile.write(foreignPid);
            harness.statusFile.write(buildStatusSnapshot({ pid: foreignPid }));
            harness.spawner.resolveChildExit(7);

            const report = await launchPromise;

            expect(report.outcome).toBe("boot-failed");

            if (report.outcome !== "boot-failed")
            {
                throw new Error("unreachable");
            }

            expect(report.exitCode).toBe(7);
            expect(harness.pidFile.read()).toBe(foreignPid);
            expect(harness.statusFile.read()?.pid).toBe(foreignPid);
        });

        test("an exit promise that rejects still reports boot-failed, with exitCode null because the code is unknowable", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();

            const launchPromise = harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            harness.spawner.rejectChildExit(new Error("exit code lost in the runtime"));

            const report = await launchPromise;

            expect(report.outcome).toBe("boot-failed");

            if (report.outcome !== "boot-failed")
            {
                throw new Error("unreachable");
            }

            expect(report.exitCode).toBeNull();
            expect(report.captureTail).toBe("");
        });
    });

    describe("readiness timeout", () => {
        // The launcher's SIGTERM (5s) and SIGKILL (2s) waits are fixed
        // class constants, so the no-response sweep genuinely elapses
        // both windows — hence this test's extended timeout.
        slowTest("a child that never publishes readiness and ignores both signals reports readiness-timed-out with the budget as waitedMs, childTerminated false, and a SIGTERM-then-SIGKILL sweep", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();

            const launchPromise = harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            appendFileSync(harness.captureLog.path, "still compiling, never bound\n", "utf-8");

            const report = await launchPromise;

            expect(report.outcome).toBe("readiness-timed-out");

            if (report.outcome !== "readiness-timed-out")
            {
                throw new Error("unreachable");
            }

            expect(report.waitedMs).toBe(400);
            expect(report.childTerminated).toBe(false);
            expect(harness.spawner.killSignalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
            expect(report.captureTail).toContain("still compiling, never bound");
            expect(report.capturePath).toBe(harness.captureLog.path);
        }, 15_000);

        test("a child that dies on SIGTERM reports childTerminated true with no SIGKILL escalation, and the pid and status files it owned are removed", async () => {
            const harness = createHarness();
            const entry = writeEntryFile();

            harness.spawner.onKillSignal = (signalName) =>
            {
                if (signalName === "SIGTERM")
                {
                    // The dying child's records exist at sweep time and
                    // carry OUR child's pid — both must be swept away.
                    harness.pidFile.write(FAKE_CHILD_PID);
                    harness.statusFile.write(buildStatusSnapshot({ pid: FAKE_CHILD_PID }));
                    harness.spawner.resolveChildExit(0);
                }
            };

            const report = await harness.launcher.launch({ entry: entry, readinessTimeoutMs: 400 });

            expect(report.outcome).toBe("readiness-timed-out");

            if (report.outcome !== "readiness-timed-out")
            {
                throw new Error("unreachable");
            }

            expect(report.waitedMs).toBe(400);
            expect(report.childTerminated).toBe(true);
            expect(harness.spawner.killSignalsReceived).toEqual(["SIGTERM"]);
            expect(existsSync(harness.pidFile.path)).toBe(false);
            expect(existsSync(harness.statusFile.path)).toBe(false);
        }, 10_000);
    });

    describe("spawn failure", () => {
        test("a spawner that throws propagates its error, and the capture fd was closed on the failure path so the same descriptor slot is free to reopen", async () => {
            const spawnRefusal = new Error("scripted spawn refusal: EAGAIN");
            const throwingSpawner = new ThrowingDetachedProcessSpawner(spawnRefusal);
            const captureLog = new ServerCaptureLog(tempRoot);
            const entry = writeEntryFile();

            const launcher = new DetachedServerLauncher({
                basePath: tempRoot,
                signaller: new FakeProcessSignaller(),
                spawner: throwingSpawner,
                probe: new FakeServerHttpProbe(),
                captureLog: captureLog,
            });

            // POSIX hands out the lowest free descriptor: opening and
            // closing now records the number the launcher's own append
            // fd will receive during the launch attempt.
            const baselineDescriptor = captureLog.openForAppend();

            closeSync(baselineDescriptor);

            let caughtError: unknown = null;

            try
            {
                await launcher.launch({ entry: entry, readinessTimeoutMs: 400 });
            }
            catch (launchError)
            {
                caughtError = launchError;
            }

            expect(caughtError).toBe(spawnRefusal);
            expect(throwingSpawner.spawnAttemptCount).toBe(1);

            // A leaked fd would still occupy the baseline slot, forcing
            // this reopen onto a higher descriptor number.
            const reopenedDescriptor = captureLog.openForAppend();

            try
            {
                expect(reopenedDescriptor).toBe(baselineDescriptor);
                expect(writeSync(reopenedDescriptor, "post-failure append still works\n")).toBeGreaterThan(0);
            }
            finally
            {
                closeSync(reopenedDescriptor);
            }
        });
    });
});
