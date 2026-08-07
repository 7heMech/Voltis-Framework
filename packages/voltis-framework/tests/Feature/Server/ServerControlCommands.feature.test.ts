import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join as joinPath } from "node:path";

import { ConsoleBootstrap } from "@voltis/modules/Console/ConsoleBootstrap";
import { ServerAlreadyRunningError } from "@voltis/modules/Server/Errors/ServerAlreadyRunningError";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import { Application } from "@voltis/modules/System/main";

import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

import { DetachedServerReaper } from "../Support/DetachedServerReaper";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { ShutdownSignalsAppFixture } from "../Support/ShutdownSignalsAppFixture";
import { SubprocessApp } from "../Support/SubprocessApp";

// The two full serve round-trips (start → ready → live traffic → stop)
// each pay a fixture compose plus a real detached child boot and land
// beyond the fast-suite budget on slower hosts, so they run behind
// `VOLTIS_TEST_SLOW=true` (the `test:feature:all:slow` script). The
// default run keeps every other path through server:start — the
// boot-failure, crash-forensics, and cross-process guard tests all
// spawn real processes too, just without the full round-trip cost.
const slowTest = test.skipIf(slowTestsEnabled() === false);

/**
 * The detached server-control surface, driven exactly as an operator drives
 * it: `new ConsoleBootstrap().run(...)` — the process-entry orchestrator
 * behind `bin/voltis.ts` — with the composed fixture root as the working
 * directory. The `server:*` commands are bootless, so the test process never
 * boots the app; the server lives in a REAL detached OS process spawned by
 * `server:start`, its own session, outside every process group the runner
 * can reach.
 *
 * That reach problem is why `DetachedServerReaper` exists and why its
 * teardown installs FIRST: a test failing between start and stop would
 * otherwise leak a live HTTP server past the entire run. Every composed
 * root is registered with the reaper before any start command runs.
 *
 * What only this tier can prove: the full start → status → stop lifecycle
 * over a real detached process, the single-instance refusal against a
 * genuinely live foreign pid, the all-or-nothing boot-failure contract
 * (error surfaced in THIS terminal, nothing left running), and the
 * crashed-instance forensics. The launcher/stopper/renderer internals are
 * held at the unit tier; this file only asserts what the operator sees and
 * what is left on disk and in the process table.
 */

const DETACHED_SERVER_FIXTURE = "detached-server-app";

// Every start-involving test pays a cold boot of a freshly composed fixture
// — the detached child compiles its dependency map before it can bind — so
// the budget is deliberately generous. A dead child fails fast regardless.
const START_TEST_TIMEOUT_MS = 60_000;
const PROCESS_GONE_TIMEOUT_MS = 5_000;
const PID_FILE_WAIT_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 25;

type CommandRunOutcome = {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
    /** stdout + stderr in capture order per stream — for assertions that only care the operator saw a line. */
    readonly combinedOutput: string;
};

/**
 * Run one `voltis <command>` through the public console entry point with the
 * real process streams captured. `--no-ansi` keeps the output deterministic
 * plain text whether or not the runner has a TTY. Streams are restored in a
 * finally block, so a failing assertion still reports normally.
 */
async function runServerCommand(
    applicationRoot: string,
    argumentVector: readonly string[]
): Promise<CommandRunOutcome>
{
    let stdoutText = "";
    let stderrText = "";

    const stdoutSpy = spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array): boolean =>
    {
        stdoutText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

        return true;
    }) as typeof process.stdout.write);

    const stderrSpy = spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array): boolean =>
    {
        stderrText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

        return true;
    }) as typeof process.stderr.write);

    try
    {
        const exitCode = await new ConsoleBootstrap().run({
            currentWorkingDirectory: applicationRoot,
            argumentVector: [...argumentVector, "--no-ansi"],
        });

        return {
            exitCode: exitCode,
            stdout: stdoutText,
            stderr: stderrText,
            combinedOutput: `${stdoutText}\n${stderrText}`,
        };
    }
    finally
    {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
    }
}

/**
 * Compose the detached-server fixture into a fresh temp root and register
 * it with the reaper BEFORE any start command can run against it — the
 * ordering that guarantees a failing test can never leak the detached
 * child it started.
 */
async function composeDetachedServerApp(): Promise<string>
{
    const applicationRoot = await FeatureFixtureComposer.compose(DETACHED_SERVER_FIXTURE);
    DetachedServerReaper.registerRoot(applicationRoot);

    return applicationRoot;
}

/**
 * Mute every console sink for the duration of `work` — used around the
 * in-process boot/run in the cross-process guard test, whose refusal path
 * deliberately prints a fatal banner. A throw from `work` still propagates
 * (streams restored first), so an unexpected failure surfaces as itself.
 */
async function withConsoleMuted(work: () => Promise<void>): Promise<void>
{
    const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);
    const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

    const stdoutSpy = spyOn(process.stdout, "write").mockImplementation((() => true) as typeof process.stdout.write);
    const stderrSpy = spyOn(process.stderr, "write").mockImplementation((() => true) as typeof process.stderr.write);

    try
    {
        await work();
    }
    finally
    {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
        consoleLogSpy.mockRestore();
        consoleErrorSpy.mockRestore();
    }
}

/** Poll a condition until it holds, failing loud with what was being waited for. */
async function waitUntilTrue(
    describeExpectation: string,
    isSatisfied: () => boolean,
    timeoutMs: number
): Promise<void>
{
    const deadline = performance.now() + timeoutMs;

    while (isSatisfied() === false)
    {
        if (performance.now() >= deadline)
        {
            throw new Error(`Timed out after ${timeoutMs}ms waiting for ${describeExpectation}.`);
        }

        await Bun.sleep(POLL_INTERVAL_MS);
    }
}

/** Bounded wait for a pid to disappear from the process table (SIGKILL is uncatchable, so this is prompt). */
async function waitUntilProcessGone(pid: number): Promise<void>
{
    const signaller = new ProcessSignaller();

    await waitUntilTrue(
        `pid ${pid} to leave the process table`,
        () => signaller.isAlive(pid) === false,
        PROCESS_GONE_TIMEOUT_MS
    );
}

/** The pid `server:start` reported to the operator — the checklist's "Server running — pid N" line. */
function extractReportedPid(startStdout: string): number
{
    const reportedPidMatch = /Server running — pid (\d+)/.exec(startStdout);

    if (reportedPidMatch === null)
    {
        throw new Error(
            `Expected the start output to contain 'Server running — pid <n>', got:\n${startStdout}`
        );
    }

    return Number(reportedPidMatch[1]);
}

describe("Detached server control commands (feature)", () => {
    // Teardown order is load-bearing (Bun runs afterEach hooks in
    // registration order): every hook that needs a composed root ALIVE runs
    // before anything that removes one. The reaper goes first — it must
    // SIGKILL a leaked detached child while its pid file still exists. The
    // subprocess teardown goes second — the cross-process guard test's
    // child serves from inside a composed root, so it must be terminated
    // before that root is swept (this hook kills its children and only then
    // removes composed roots, which is safe for the detached roots too: the
    // reaper has already swept them). Isolation goes last, once nothing is
    // running anywhere.
    DetachedServerReaper.installTeardown();
    SubprocessApp.installTeardown();
    FeatureTestHarness.installIsolation({
        envVars: [
            "APP_HOSTNAME",
            "APP_PORT",
            "APP_SHUTDOWN_TIMEOUT_MS",
            "APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS",
        ],
    });

    slowTest("the full lifecycle: server:start detaches a serving instance, server:status reports it running, server:stop stops it gracefully, and a final server:status finds a clean stop with no instance files left", async () => {
        const applicationRoot = await composeDetachedServerApp();
        const pidFile = new ServerPidFile(applicationRoot);
        const statusFile = new ServerStatusFile(applicationRoot);

        const startOutcome = await runServerCommand(applicationRoot, ["server:start"]);

        expect(startOutcome.exitCode).toBe(0);
        expect(startOutcome.stdout).toContain("Server running — pid");

        // The checklist's probe line proves the instance answers real HTTP
        // traffic — and pins the RESPONDED branch, not the process-is-up-
        // but-unreachable warning the renderer would print instead.
        expect(startOutcome.combinedOutput).toContain("HTTP responding at http://127.0.0.1:");
        expect(startOutcome.combinedOutput).not.toContain("HTTP probe could not reach");

        // The pid the operator was told is the pid the instance lock names.
        const startedPid = extractReportedPid(startOutcome.stdout);
        expect(pidFile.read()).toBe(startedPid);
        expect(existsSync(statusFile.path)).toBe(true);

        const runningStatusOutcome = await runServerCommand(applicationRoot, ["server:status"]);

        expect(runningStatusOutcome.exitCode).toBe(0);
        expect(runningStatusOutcome.stdout).toContain(`running — pid ${startedPid}`);

        // The assembled detached-logging contract, verifiable only here:
        // the child ran `serve --detached`, so its console transport is a
        // NullTransport, the phase-1 boot logger is silenced, and the
        // startup box is skipped — a healthy start therefore leaves the
        // stdio capture file EMPTY. Anything in it means some layer of
        // the suppression chain (policy → bootForCommand → configurator
        // → serve) has come apart.
        const captureLogPath = joinPath(applicationRoot, "storage", "logs", "server-console.log");
        expect(readFileSync(captureLogPath, "utf-8")).toBe("");

        const stopOutcome = await runServerCommand(applicationRoot, ["server:stop"]);

        expect(stopOutcome.exitCode).toBe(0);

        // Pin the GRACEFUL stop branch: the forced variant renders
        // "Server stopped (forced)." after a SIGKILL escalation instead.
        expect(stopOutcome.combinedOutput).toContain(`Server stopped — pid ${startedPid}`);
        expect(stopOutcome.combinedOutput).not.toContain("forced");

        expect(new ProcessSignaller().isAlive(startedPid)).toBe(false);

        const stoppedStatusOutcome = await runServerCommand(applicationRoot, ["server:status"]);

        expect(stoppedStatusOutcome.exitCode).toBe(1);
        expect(stoppedStatusOutcome.combinedOutput).toContain("Server is not running.");

        // Pin the CLEAN-stop branch: a graceful shutdown removed its own
        // instance files, so status must not offer the stale-file sweep.
        expect(stoppedStatusOutcome.combinedOutput).not.toContain("Stale instance files remain");
        expect(existsSync(pidFile.path)).toBe(false);
        expect(existsSync(statusFile.path)).toBe(false);
    }, START_TEST_TIMEOUT_MS);

    slowTest("a second server:start against a live instance is refused with exit 1 naming the running pid — and the refusal leaves the first instance serving untouched", async () => {
        const applicationRoot = await composeDetachedServerApp();
        const pidFile = new ServerPidFile(applicationRoot);

        const firstStartOutcome = await runServerCommand(applicationRoot, ["server:start"]);
        expect(firstStartOutcome.exitCode).toBe(0);

        const runningPid = extractReportedPid(firstStartOutcome.stdout);

        const secondStartOutcome = await runServerCommand(applicationRoot, ["server:start"]);

        expect(secondStartOutcome.exitCode).toBe(1);

        // The refusal message is unique to the already-running branch and
        // must name the LIVE pid, so the operator knows what to inspect.
        expect(secondStartOutcome.combinedOutput).toContain(
            `A server is already running from this directory (pid ${runningPid}).`
        );

        // The refusal is read-only: the first instance keeps running and
        // keeps its lock.
        expect(new ProcessSignaller().isAlive(runningPid)).toBe(true);
        expect(pidFile.read()).toBe(runningPid);

        const stopOutcome = await runServerCommand(applicationRoot, ["server:stop"]);
        expect(stopOutcome.exitCode).toBe(0);
        expect(stopOutcome.combinedOutput).toContain(`Server stopped — pid ${runningPid}`);
    }, START_TEST_TIMEOUT_MS);

    // Deliberately absent here: "server:stop when never started". That
    // flow has no assembled-only behaviour — no process, no files, no
    // cross-process reach — so per the feature-testing rules it lives at
    // the unit tier (ServerStopCommand.test.ts owns it).

    test("a child that dies during boot never detaches: server:start exits 1, surfaces the fatal boot error in THIS terminal via the capture tail, and leaves no instance files and no process behind", async () => {
        const applicationRoot = await composeDetachedServerApp();
        const pidFile = new ServerPidFile(applicationRoot);
        const statusFile = new ServerStatusFile(applicationRoot);

        // Break the app the way a real deployment breaks: a required config
        // file missing from the COMPOSED copy (the committed fixture stays
        // intact). The child's boot dies with LoggingConfigMissingError.
        await rm(joinPath(applicationRoot, "config", "logging.ts"));

        const startOutcome = await runServerCommand(applicationRoot, ["server:start"]);

        expect(startOutcome.exitCode).toBe(1);

        // Pin the boot-failed branch — the child EXITED (code 1 from the
        // fixture's entry), which is a different report from the
        // readiness-timed-out branch's "did not become ready" message.
        expect(startOutcome.combinedOutput).toContain(
            "The server exited during boot (exit code 1) — nothing is left running."
        );

        // The all-or-nothing contract's visible half: the child's fatal
        // banner is replayed into the operator's terminal from the capture
        // log, so the message below could only have travelled child →
        // capture file → tail render. The phrase is unique to
        // LoggingConfigMissingError.
        expect(startOutcome.combinedOutput).toContain("Child output:");
        expect(startOutcome.combinedOutput).toContain("Required 'logging' config is not set");

        // ...and the invisible half: nothing detached survives the failure.
        expect(existsSync(pidFile.path)).toBe(false);
        expect(existsSync(statusFile.path)).toBe(false);
    }, START_TEST_TIMEOUT_MS);

    test("after the running instance is SIGKILLed, server:status exits 1 reporting the unclean exit with forensics from the last heartbeat snapshot, and server:stop sweeps the stale files", async () => {
        const applicationRoot = await composeDetachedServerApp();
        const pidFile = new ServerPidFile(applicationRoot);
        const statusFile = new ServerStatusFile(applicationRoot);

        const startOutcome = await runServerCommand(applicationRoot, ["server:start"]);
        expect(startOutcome.exitCode).toBe(0);

        const killedPid = extractReportedPid(startOutcome.stdout);

        // SIGKILL gives the instance no chance to remove its files — the
        // exact shape of a crash or an OOM kill.
        process.kill(killedPid, "SIGKILL");
        await waitUntilProcessGone(killedPid);

        const crashedStatusOutcome = await runServerCommand(applicationRoot, ["server:status"]);

        expect(crashedStatusOutcome.exitCode).toBe(1);

        // Pin the unclean-exit branch: dead pid but instance files present
        // — distinct from the clean-stop render ("Server is not running.")
        // asserted in the lifecycle test.
        expect(crashedStatusOutcome.combinedOutput).toContain(
            `the instance lock names pid ${killedPid}, which is dead`
        );
        expect(crashedStatusOutcome.combinedOutput).toContain("crashed or was force-killed");

        // The forensics come from the final heartbeat snapshot the SIGKILL
        // left behind — each line only renders when that snapshot survived
        // and matches the dead pid.
        expect(crashedStatusOutcome.combinedOutput).toContain("Started:");
        expect(crashedStatusOutcome.combinedOutput).toContain("Last heartbeat:");
        expect(crashedStatusOutcome.combinedOutput).toContain("Requests served by then:");
        expect(crashedStatusOutcome.combinedOutput).toContain("Console capture:");

        // Cleanup is stop's job, and it reports the sweep explicitly.
        const sweepOutcome = await runServerCommand(applicationRoot, ["server:stop"]);

        expect(sweepOutcome.exitCode).toBe(0);
        expect(sweepOutcome.combinedOutput).toContain("Server is not running — removed stale instance files.");
        expect(existsSync(pidFile.path)).toBe(false);
        expect(existsSync(statusFile.path)).toBe(false);
    }, START_TEST_TIMEOUT_MS);

    test("the single-instance guard refuses run() across REAL process boundaries: an in-process boot over a root already served by another OS process throws ServerAlreadyRunningError naming that process's pid — and leaves the live instance untouched", async () => {
        // This cross-process shape — not an in-process-twice variant — is
        // the guard's proof: the recorder tolerates its OWN pid by design
        // (an abandoned in-process teardown must not brick a restart), so
        // booting and running twice inside one process passes WITHOUT the
        // guard doing anything. Only a foreign live pid exercises the
        // refusal, and only another OS process provides one honestly.
        const subprocessRoot = await ShutdownSignalsAppFixture.compose();
        const subprocessApp = await SubprocessApp.start(subprocessRoot);
        const pidFile = new ServerPidFile(subprocessRoot);
        const statusFile = new ServerStatusFile(subprocessRoot);

        // The readiness line is written just before the instance record, so
        // the lock can trail the "server started" output by a beat.
        await waitUntilTrue(
            "the subprocess to write its instance lock",
            () => pidFile.read() !== null,
            PID_FILE_WAIT_TIMEOUT_MS
        );

        const subprocessPid = pidFile.read();
        expect(subprocessPid).not.toBeNull();

        // Tie the recorded pid to the very server the subprocess bound:
        // the status snapshot for that pid names the OS-assigned port the
        // subprocess reported on startup. (SubprocessApp exposes no child
        // pid, so the port is the identity link.)
        const statusSnapshot = statusFile.read();
        expect(statusSnapshot).not.toBeNull();
        expect(statusSnapshot?.pid).toBe(subprocessPid as number);
        expect(String(statusSnapshot?.port)).toBe(new URL(subprocessApp.baseUrl).port);

        const inProcessApplication = new Application({ basePath: subprocessRoot });
        FeatureApp.adopt(inProcessApplication, subprocessRoot);

        let runRefusal: unknown = null;

        // Muted: boot narrates to the console, and the refusal path prints
        // the fatal-run banner by contract — expected noise here. An
        // unexpected boot throw still propagates and fails the test as itself.
        await withConsoleMuted(async () => {
            await inProcessApplication.boot();

            try
            {
                inProcessApplication.run();
            }
            catch (thrownByRun)
            {
                runRefusal = thrownByRun;
            }
        });

        expect(runRefusal).toBeInstanceOf(ServerAlreadyRunningError);

        const alreadyRunningError = runRefusal as ServerAlreadyRunningError;
        expect(alreadyRunningError.existingPid).toBe(subprocessPid as number);
        expect(alreadyRunningError.pidFilePath).toBe(pidFile.path);

        // The refusal fired BEFORE any bind, so the live instance is
        // untouched: its lock still stands and it still answers traffic.
        expect(pidFile.read()).toBe(subprocessPid as number);

        const probeResponse = await subprocessApp.fetch("/hello");
        expect(probeResponse.status).toBe(200);
        expect(await probeResponse.json()).toEqual({ message: "hello" });
    }, START_TEST_TIMEOUT_MS);
});
