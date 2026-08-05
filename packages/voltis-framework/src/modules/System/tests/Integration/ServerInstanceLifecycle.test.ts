import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { ServerAlreadyRunningError } from "@voltis/modules/Server/Errors/ServerAlreadyRunningError";
import { Application } from "@voltis/modules/System/Application";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * The assembled server-instance record over a REAL `Application.boot()` and
 * `run()`: the pid lock and status snapshot at
 * `storage/framework/server.pid` / `server.status.json`, the single-instance
 * guard that refuses a second start against a live lock, stale-lock
 * reclamation, and the removal of both files on a settled `shutdown()`.
 *
 * The recorder, pid file, status file, and signaller each have their own
 * unit suites under `Server/tests/Unit/`; what this file pins is the WIRING —
 * that `Application` builds the recorder with the app's real identity
 * (name, environment, shutdown budget, log paths), that `run()` (not
 * `boot()`) arms the guard and publishes the record via `ServerManager`, and
 * that the failure and teardown paths leave the disk in the documented state.
 *
 * Every boot here runs over a DISPOSABLE TEMP COPY of this module's own
 * fixture app (`../fixtures/app`), because `run()` genuinely writes instance
 * files under `<basePath>/storage/framework/` — booting the repo-tracked
 * fixture in place would write into the repository. The copy carries a
 * `tsconfig.json` mapping `@voltis/*` to this repo's `src/` so the fixture's
 * alias imports still resolve from outside the repo tree, and rewrites
 * `config/app.ts` / `config/logging.ts` with literal values: literals keep
 * the boot hermetic against ambient `APP_*` environment variables, and the
 * file log transport (relative path, resolved against the temp base path) is
 * what makes the status snapshot's `logFiles` threading observable.
 */

const systemFixtureAppSourcePath = fileURLToPath(
    new URL("../fixtures/app", import.meta.url)
);

const frameworkSourceRootPath = fileURLToPath(new URL("../../../../", import.meta.url));

const FIXTURE_APP_NAME = "ServerInstanceFixtureApp";
const FIXTURE_ENVIRONMENT = "test";
const FIXTURE_LOG_RELATIVE_PATH = joinPath("storage", "logs", "app.log");

/** Upper bound on every wait for a spawned child process, so a stuck child fails the test loudly instead of hanging the file. */
const CHILD_WAIT_BOUND_MS = 5_000;

const FULL_LIFECYCLE_TEST_TIMEOUT_MS = 30_000;

const tempFixtureTsconfigContents = `${JSON.stringify(
    {
        compilerOptions: {
            paths: { "@voltis/*": [joinPath(frameworkSourceRootPath, "*")] },
        },
    },
    null,
    4
)}\n`;

// Literal values (no env() reads) keep the temp fixture hermetic: an ambient
// APP_NAME / APP_PORT in the invoking shell must never change what boots.
// Port 0 asks the OS for an ephemeral port, so parallel runs cannot collide.
const tempFixtureAppConfigContents = `export const appConfig = {
    name: "${FIXTURE_APP_NAME}",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    environment: "${FIXTURE_ENVIRONMENT}",
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
};
`;

// A single file transport whose relative path resolves against the temp base
// path — the resolved absolute path is what the status snapshot must carry.
const tempFixtureLoggingConfigContents = `import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

export const loggingConfig: LoggingConfigShape = {
    level: "info",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "file", path: ${JSON.stringify(FIXTURE_LOG_RELATIVE_PATH)} }],
};
`;

type SpawnedChildProcess = ReturnType<typeof Bun.spawn>;

// Every application a test booted, so the afterEach can guarantee a settled
// shutdown even when a test fails midway — a leaked app holds a bound port,
// an open log file handle, and (after run()) its on-disk instance record.
const applicationsAwaitingTeardown = new Set<Application>();

// Every child process a test spawned, so the afterEach can guarantee no child
// outlives its test even when an assertion throws before the test's own kill.
const spawnedChildProcesses: SpawnedChildProcess[] = [];

// Every temp root a test created, removed after the applications above have
// settled their shutdowns (the logger holds an open handle under the root).
const tempRootsAwaitingRemoval: string[] = [];

async function awaitWithinBound<ValueType>(
    pending: Promise<ValueType>,
    boundMs: number,
    waitDescription: string
): Promise<ValueType>
{
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

    const boundExceeded = new Promise<never>((_, reject) =>
    {
        timeoutHandle = setTimeout(
            () => reject(new Error(`Timed out after ${boundMs}ms waiting for ${waitDescription}.`)),
            boundMs
        );
    });

    try
    {
        return await Promise.race([pending, boundExceeded]);
    }
    finally
    {
        if (timeoutHandle !== null)
        {
            clearTimeout(timeoutHandle);
        }
    }
}

/**
 * Copy the System fixture app into a fresh temp root and shape it for a
 * server-instance boot: alias-resolving tsconfig, hermetic literal app
 * config, and a file log transport under the root. The returned path is
 * canonicalised (`realpath`) so every path derived from it — including the
 * log file paths the status snapshot carries — compares by strict equality.
 */
async function createTempFixtureApp(): Promise<string>
{
    const tempRoot = await realpath(
        await mkdtemp(joinPath(tmpdir(), "voltis-server-instance-"))
    );

    tempRootsAwaitingRemoval.push(tempRoot);

    await cp(systemFixtureAppSourcePath, tempRoot, { recursive: true });

    // The repo fixture never commits a storage/ tree, but another suite's
    // interrupted run could have left one behind — a copied stale lock would
    // corrupt the guard scenarios below, so start from a clean slate.
    await rm(joinPath(tempRoot, "storage"), { recursive: true, force: true });

    await writeFile(joinPath(tempRoot, "tsconfig.json"), tempFixtureTsconfigContents, "utf-8");
    await writeFile(joinPath(tempRoot, "config", "app.ts"), tempFixtureAppConfigContents, "utf-8");
    await writeFile(joinPath(tempRoot, "config", "logging.ts"), tempFixtureLoggingConfigContents, "utf-8");

    return tempRoot;
}

function instancePidFilePath(tempRoot: string): string
{
    return joinPath(tempRoot, "storage", "framework", "server.pid");
}

function instanceStatusFilePath(tempRoot: string): string
{
    return joinPath(tempRoot, "storage", "framework", "server.status.json");
}

async function bootTempFixtureApplication(tempRoot: string): Promise<Application>
{
    const application = new Application({ basePath: tempRoot });

    applicationsAwaitingTeardown.add(application);
    await application.boot();

    return application;
}

/**
 * Write a pid lock the way another process would — plain fs writes, not the
 * framework's own `ServerPidFile` — so the guard is exercised against an
 * externally-authored file rather than one shaped by the class under test.
 */
async function writeInstanceLockNaming(tempRoot: string, pid: number): Promise<void>
{
    const lockPath = instancePidFilePath(tempRoot);

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(lockPath, `${pid}\n`, "utf-8");
}

/** A foreign process that stays alive well past every bounded wait in this file; the owning test kills it in its finally. */
function spawnLongLivedForeignProcess(): SpawnedChildProcess
{
    const childProcess = Bun.spawn([process.execPath, "-e", "await Bun.sleep(60000)"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
    });

    spawnedChildProcesses.push(childProcess);

    return childProcess;
}

/** Spawn a child that exits immediately and wait for it to die — its pid is then a REAL dead process's pid, not a guessed number. */
async function reapedDeadProcessPid(): Promise<number>
{
    const shortLivedChild = Bun.spawn([process.execPath, "-e", ""], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
    });

    spawnedChildProcesses.push(shortLivedChild);

    await awaitWithinBound(
        shortLivedChild.exited,
        CHILD_WAIT_BOUND_MS,
        "the short-lived child process to exit"
    );

    return shortLivedChild.pid;
}

async function tearDownBootedApplications(): Promise<void>
{
    const pendingTeardowns = [...applicationsAwaitingTeardown].map(
        (application) => application.shutdown()
    );

    applicationsAwaitingTeardown.clear();

    // Deliberately not swallowed: a teardown that rejects here means a test
    // left an application in a state it did not account for, and that should
    // fail the test rather than leak silently into the next one.
    await Promise.all(pendingTeardowns);
}

async function reapSpawnedChildProcesses(): Promise<void>
{
    const lingeringChildProcesses = spawnedChildProcesses.splice(0);

    for (const childProcess of lingeringChildProcesses)
    {
        if (childProcess.exitCode === null && childProcess.signalCode === null)
        {
            childProcess.kill("SIGKILL");
        }

        await awaitWithinBound(
            childProcess.exited,
            CHILD_WAIT_BOUND_MS,
            `spawned child process ${childProcess.pid} to exit during teardown`
        );
    }
}

async function removeTempRoots(): Promise<void>
{
    const rootsToRemove = tempRootsAwaitingRemoval.splice(0);

    for (const tempRoot of rootsToRemove)
    {
        await rm(tempRoot, { recursive: true, force: true });
    }
}

describe("Server instance files over a real application lifecycle", () => {
    beforeEach(() => {
        resetFrameworkGlobals();
    });

    afterEach(async () => {
        try
        {
            await tearDownBootedApplications();
        }
        finally
        {
            await reapSpawnedChildProcesses();
            await removeTempRoots();
            resetFrameworkGlobals();
        }
    });

    describe("boot() alone", () => {
        test("creates neither server.pid nor server.status.json — the guard and recorder arm at run(), not boot()", async () => {
            const tempRoot = await createTempFixtureApp();

            await bootTempFixtureApplication(tempRoot);

            expect(existsSync(instancePidFilePath(tempRoot))).toBe(false);
            expect(existsSync(instanceStatusFilePath(tempRoot))).toBe(false);
        }, FULL_LIFECYCLE_TEST_TIMEOUT_MS);
    });

    describe("run() publishing the instance record", () => {
        test("server.pid holds exactly this process's pid and a trailing newline — the plain-text shape `kill $(cat server.pid)` relies on", async () => {
            const tempRoot = await createTempFixtureApp();
            const application = await bootTempFixtureApplication(tempRoot);

            application.run();

            const pidFileContents = await readFile(instancePidFilePath(tempRoot), "utf-8");

            expect(pidFileContents).toBe(`${process.pid}\n`);
        }, FULL_LIFECYCLE_TEST_TIMEOUT_MS);

        test("server.status.json snapshots the bound address, app identity, live counters, shutdown budget, entry, and log file paths", async () => {
            const tempRoot = await createTempFixtureApp();
            const application = await bootTempFixtureApplication(tempRoot);

            application.run();

            const rawSnapshot = await readFile(instanceStatusFilePath(tempRoot), "utf-8");
            const snapshot = JSON.parse(rawSnapshot) as Record<string, unknown>;

            expect(snapshot["pid"]).toBe(process.pid);

            // The BOUND port, not the configured one — the fixture configures
            // port 0, so only the OS-assigned port proves the snapshot was
            // written after the bind with the listener's real address.
            expect(application.serverPort).toBeGreaterThan(0);
            expect(snapshot["port"]).toBe(application.serverPort);
            expect(snapshot["hostname"]).toBe("127.0.0.1");
            expect(typeof snapshot["url"]).toBe("string");
            expect(snapshot["url"] as string).toContain(`:${application.serverPort}`);

            // App identity threaded from the fixture's config — literal
            // values a framework default could never produce.
            expect(snapshot["appName"]).toBe(FIXTURE_APP_NAME);
            expect(snapshot["environment"]).toBe(FIXTURE_ENVIRONMENT);

            // The server's own resolved shutdown budget, published so a
            // bootless server:stop can derive a wait without config access.
            expect(typeof snapshot["resolvedShutdownTimeoutMs"]).toBe("number");
            expect(Number.isFinite(snapshot["resolvedShutdownTimeoutMs"] as number)).toBe(true);
            expect(snapshot["resolvedShutdownTimeoutMs"] as number).toBeGreaterThan(0);

            expect(typeof snapshot["entry"]).toBe("string");
            expect((snapshot["entry"] as string).length).toBeGreaterThan(0);

            // The configured file transport's path, resolved absolute against
            // the application base path — i.e. under this test's temp root.
            expect(snapshot["logFiles"]).toEqual([joinPath(tempRoot, FIXTURE_LOG_RELATIVE_PATH)]);

            // Both timestamps are parseable ISO instants, and no request has
            // been served yet, so both counters start from zero.
            expect(Number.isFinite(Date.parse(snapshot["startedAt"] as string))).toBe(true);
            expect(Number.isFinite(Date.parse(snapshot["heartbeatAt"] as string))).toBe(true);
            expect(snapshot["requestsServed"]).toBe(0);
            expect(snapshot["activeRequests"]).toBe(0);
        }, FULL_LIFECYCLE_TEST_TIMEOUT_MS);
    });

    describe("shutdown() withdrawing the instance record", () => {
        test("removes both instance files, and a fresh application can boot and run over the same root immediately afterwards", async () => {
            const tempRoot = await createTempFixtureApp();
            const firstApplication = await bootTempFixtureApplication(tempRoot);

            firstApplication.run();

            // Both files existed before the shutdown — without this, "removed
            // afterwards" would pass vacuously for a run that never wrote them.
            expect(existsSync(instancePidFilePath(tempRoot))).toBe(true);
            expect(existsSync(instanceStatusFilePath(tempRoot))).toBe(true);

            const report = await firstApplication.shutdown();

            expect(report.outcome).toBe("clean");
            expect(existsSync(instancePidFilePath(tempRoot))).toBe(false);
            expect(existsSync(instanceStatusFilePath(tempRoot))).toBe(false);

            // A second boot in the same process needs the same clean slate a
            // new process would have — the same sweep the beforeEach performs.
            resetFrameworkGlobals();

            const secondApplication = await bootTempFixtureApplication(tempRoot);

            // A leftover lock would make this throw ServerAlreadyRunningError;
            // reaching the assertions below IS the "starts cleanly" proof.
            secondApplication.run();

            expect(secondApplication.serverPort).toBeGreaterThan(0);
            expect(await readFile(instancePidFilePath(tempRoot), "utf-8")).toBe(`${process.pid}\n`);
        }, FULL_LIFECYCLE_TEST_TIMEOUT_MS);
    });

    describe("the single-instance guard against a pre-existing pid lock", () => {
        test("a LIVE foreign process holding the lock: run() throws ServerAlreadyRunningError naming that pid, and the foreign lock survives untouched", async () => {
            const tempRoot = await createTempFixtureApp();
            const application = await bootTempFixtureApplication(tempRoot);
            const foreignProcess = spawnLongLivedForeignProcess();

            try
            {
                await writeInstanceLockNaming(tempRoot, foreignProcess.pid);

                let runRefusal: unknown = null;

                try
                {
                    application.run();
                }
                catch (thrownFromRun)
                {
                    runRefusal = thrownFromRun;
                }

                // The specific guard error with the foreign pid — not just
                // "run() threw": a bind failure or any other run error would
                // not satisfy the instanceof, the pid, or the path below.
                expect(runRefusal).toBeInstanceOf(ServerAlreadyRunningError);

                if (!(runRefusal instanceof ServerAlreadyRunningError))
                {
                    throw new Error("Unreachable — the assertion above pins the error type.");
                }

                expect(runRefusal.existingPid).toBe(foreignProcess.pid);
                expect(runRefusal.pidFilePath).toBe(instancePidFilePath(tempRoot));
                expect(runRefusal.message).toContain(
                    `process ${foreignProcess.pid} holds the instance lock`
                );

                // The refusal happened BEFORE recordStarted, so the failure
                // path's best-effort file release has nothing of ours to
                // remove — deleting the foreign lock here would tear down a
                // LIVE instance's record from the losing process.
                expect(await readFile(instancePidFilePath(tempRoot), "utf-8"))
                    .toBe(`${foreignProcess.pid}\n`);
                expect(existsSync(instanceStatusFilePath(tempRoot))).toBe(false);
            }
            finally
            {
                foreignProcess.kill("SIGKILL");
                await awaitWithinBound(
                    foreignProcess.exited,
                    CHILD_WAIT_BOUND_MS,
                    "the foreign child process to exit after SIGKILL"
                );
            }
        }, FULL_LIFECYCLE_TEST_TIMEOUT_MS);

        test("a dead process's leftover lock is stale: run() succeeds and the lock now names this process", async () => {
            const tempRoot = await createTempFixtureApp();
            const application = await bootTempFixtureApplication(tempRoot);
            const deadProcessPid = await reapedDeadProcessPid();

            await writeInstanceLockNaming(tempRoot, deadProcessPid);

            // A guard that refused on ANY existing lock — losing the
            // live-versus-stale distinction — would throw here instead.
            application.run();

            expect(application.serverPort).toBeGreaterThan(0);
            expect(await readFile(instancePidFilePath(tempRoot), "utf-8")).toBe(`${process.pid}\n`);
            expect(existsSync(instanceStatusFilePath(tempRoot))).toBe(true);
        }, FULL_LIFECYCLE_TEST_TIMEOUT_MS);
    });
});
