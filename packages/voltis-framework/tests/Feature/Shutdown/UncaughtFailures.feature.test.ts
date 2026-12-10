import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { LogFileReader } from "../Support/LogFileReader";
import type { LoggedEntry } from "../Support/LogFileReader";
import { UncaughtFailuresAppFixture } from "../Support/UncaughtFailuresAppFixture";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

/**
 * Failures no kernel catches, observed from outside the process: an
 * exception a timer or a `node:fs` callback throws, a promise rejected with
 * nothing awaiting it, and a listener that throws as a request's scope is
 * disposed. Each case composes the uncaught-failure app and spawns its
 * canonical `main.ts` as a real OS process, since the test runner takes
 * such failures in its own process for itself. It asserts on what only a
 * separate process shows: the exit code, what reached the log file, and
 * what reached stderr when no log transport wrote a failure.
 *
 * What the framework promises, and so what these cases pin:
 *
 * - An uncaught exception is fatal: it is logged at fatal level with the
 *   id of the request whose code threw, requests already in flight finish,
 *   and the process exits with code 1. A second one during that shutdown
 *   exits at once.
 * - An unhandled rejection is logged as an error and the process carries
 *   on, unless `app.unhandledRejections` is `'exit'`, which makes it fatal.
 * - A failure the framework had contained is logged and the process
 *   carries on.
 * - Nothing is lost: a failure no transport wrote reaches stderr.
 * - A transport that cannot write a record immediately, as one reporting
 *   to an error tracker cannot, still receives a fatal record before the
 *   process exits, and the log file beside it holds that record once.
 * - A fatal record the application logs itself with `exit: true` is on
 *   stderr when the process ends, if no transport wrote it immediately.
 * - A one-shot command keeps the runtime's own handling, and a
 *   long-running command is told of the fatal failure and still exits 1.
 *
 * The canary at the end pins the other side: a suite that serves an
 * application in-process still fails on a stray rejection, so the
 * framework's listener never hides one from a test.
 *
 * No `FeatureTestHarness.installIsolation()`: nothing boots in this
 * process. `SubprocessApp.installTeardown()` guarantees no spawned app
 * outlives its case and removes every composed root.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const PROCESS_TEST_TIMEOUT_MS = 30_000;

/** The fatal record an uncaught exception produces, as the log writes its message. */
const UNCAUGHT_EXCEPTION_MESSAGE =
    "An exception was thrown and nothing caught it, so the process is no longer in a known state. It shuts down " +
    "and exits with code 1.";

/** A spawned app and the root it was composed in. */
type SpawnedApp = {
    readonly app: SubprocessApp;
    readonly applicationRoot: string;
};

/**
 * Composes the uncaught-failure app and serves it in its own process, with
 * only the settings a case gives. The spawn is hermetic, so an unset
 * setting takes the composed app's `env.schema.ts` default.
 */
async function serveApp(
    env: Readonly<Record<string, string>> = {},
    readiness: "http-server" | "status-file" = "http-server"
): Promise<SpawnedApp>
{
    const applicationRoot = await UncaughtFailuresAppFixture.compose();
    const app = await SubprocessApp.start(applicationRoot, { env: env, readiness: { kind: readiness } });

    return { app: app, applicationRoot: applicationRoot };
}

/** Every record the spawned app wrote to its log file. */
async function loggedEntries(applicationRoot: string): Promise<readonly LoggedEntry[]>
{
    return await LogFileReader.entries(join(applicationRoot, UncaughtFailuresAppFixture.LOG_FILE));
}

/** Waits until the spawned app's log file holds a record `isAwaited` accepts, and hands back every record up to it. */
async function entriesThrough(
    applicationRoot: string,
    awaitedRecord: string,
    isAwaited: (entry: LoggedEntry) => boolean
): Promise<readonly LoggedEntry[]>
{
    return await LogFileReader.entriesThrough(join(applicationRoot, UncaughtFailuresAppFixture.LOG_FILE), awaitedRecord, isAwaited);
}

/** The message of the error a record's context carries, as the log wrote it. */
function loggedErrorMessage(entry: LoggedEntry): unknown
{
    const loggedError = entry.context["error"];

    return typeof loggedError === "object" && loggedError !== null && Array.isArray(loggedError) === false
        ? (loggedError as { readonly message?: unknown }).message
        : undefined;
}

/**
 * Issues a request the app holds open for `delayMs`, settling with how it
 * ended either way, so the pending fetch never becomes a rejection of the
 * test's own.
 */
function requestHeldOpenFor(app: SubprocessApp, delayMs: number): Promise<"completed" | "connection-cut">
{
    return app.fetch(`/slow?ms=${delayMs}`).then(
        async (response) =>
        {
            await response.json();

            return "completed" as const;
        },
        () => "connection-cut" as const
    );
}

/** Waits until the held request is inside its handler, so what follows lands while it is in flight. */
async function waitUntilInFlight(app: SubprocessApp, delayMs: number): Promise<void>
{
    await app.waitForStandardOutput(`FIXTURE_SLOW_REQUEST_ENTERED:${delayMs}`);
}

/** Waits until the app has written `fragment` to stderr, failing after `timeoutMs`. */
async function waitForStandardError(app: SubprocessApp, fragment: string, timeoutMs: number = 5_000): Promise<void>
{
    const deadline = performance.now() + timeoutMs;

    while (app.standardError.includes(fragment) === false)
    {
        if (performance.now() >= deadline)
        {
            throw new Error(`The app wrote no '${fragment}' to stderr within ${timeoutMs}ms. It wrote: ${app.standardError}`);
        }

        await Bun.sleep(20);
    }
}

async function expectStillServing(app: SubprocessApp): Promise<void>
{
    const response = await app.fetch("/hello");

    expect(response.status).toBe(200);
}

describe("failures no kernel catches, in a spawned application", () =>
{
    SubprocessApp.installTeardown();

    describe("an uncaught exception ends the process's run", () =>
    {
        test(
            "one thrown in a request's timer is logged as fatal with that request's id, a request in flight still finishes, and the process exits with code 1",
            async () =>
            {
                const { app, applicationRoot } = await serveApp();
                const heldRequest = requestHeldOpenFor(app, 1_500);

                await waitUntilInFlight(app, 1_500);

                const crashResponse = await app.fetch("/crash/timer?delayMs=100");
                const crashRequestId = crashResponse.headers.get("x-request-id");
                const exit = await app.waitForExit();

                expect(exit).toEqual({ exitCode: 1, signalCode: null });
                expect(await heldRequest).toBe("completed");
                expect(crashRequestId).not.toBeNull();

                const entries = await loggedEntries(applicationRoot);
                const fatalEntries = entries.filter((entry) => entry.level === "fatal");

                expect(fatalEntries).toHaveLength(1);
                expect(fatalEntries[0]?.channel).toBe("Application");
                expect(fatalEntries[0]?.message).toBe(UNCAUGHT_EXCEPTION_MESSAGE);
                expect(fatalEntries[0]?.context["origin"]).toBe("uncaught-exception");
                expect(loggedErrorMessage(fatalEntries[0] as LoggedEntry)).toBe("crash probe: thrown in a timer");
                expect(fatalEntries[0]?.extra["requestId"]).toBe(crashRequestId);

                // The shutdown runs outside the request whose code threw, so
                // none of its own records carries that request's id.
                const shutdownEntries = entries.filter((entry) => entry.message === "Application shutting down...");

                expect(shutdownEntries).toHaveLength(1);
                expect(shutdownEntries[0]?.extra["requestId"]).toBeUndefined();
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "one thrown in a node:fs callback takes the same path",
            async () =>
            {
                const { app, applicationRoot } = await serveApp();

                await app.fetch("/crash/fs");

                expect(await app.waitForExit()).toEqual({ exitCode: 1, signalCode: null });

                const fatalEntries = (await loggedEntries(applicationRoot)).filter((entry) => entry.level === "fatal");

                expect(fatalEntries.map((entry) => entry.context["origin"])).toEqual(["uncaught-exception"]);
                expect(loggedErrorMessage(fatalEntries[0] as LoggedEntry)).toBe("crash probe: thrown in a node:fs callback");
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "a second one during the shutdown the first started exits at once with code 1, without waiting for the request in flight",
            async () =>
            {
                const { app, applicationRoot } = await serveApp();
                const heldRequest = requestHeldOpenFor(app, 8_000);

                await waitUntilInFlight(app, 8_000);

                const crashedAtMs = performance.now();

                await app.fetch("/crash/twice?firstMs=50&secondMs=400");

                expect(await app.waitForExit()).toEqual({ exitCode: 1, signalCode: null });
                // Well short of the held request's 8 s: the exit did not wait for it.
                expect(performance.now() - crashedAtMs).toBeLessThan(5_000);
                expect(await heldRequest).toBe("connection-cut");

                const fatalMessages = (await loggedEntries(applicationRoot))
                    .filter((entry) => entry.level === "fatal")
                    .map((entry) => loggedErrorMessage(entry));

                expect(fatalMessages).toEqual([
                    "crash probe: the first uncaught exception",
                    "crash probe: the second uncaught exception",
                ]);
                // `serve` attaches the console's shutdown reporter, which ends its line.
                expect(app.standardError).toContain("Force quit — a second fatal failure during shutdown");
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "one thrown during a shutdown a signal started makes the process exit with code 1, never 0",
            async () =>
            {
                const { app } = await serveApp();

                await app.fetch("/crash/timer?delayMs=500");

                const heldRequest = requestHeldOpenFor(app, 1_500);

                await waitUntilInFlight(app, 1_500);
                app.signal("SIGTERM");

                expect(await app.waitForExit()).toEqual({ exitCode: 1, signalCode: null });
                expect(await heldRequest).toBe("completed");
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "the server's pid and status files are left behind, so server:status reports that the server exited uncleanly",
            async () =>
            {
                const { app, applicationRoot } = await serveApp();

                await app.fetch("/crash/timer");

                expect(await app.waitForExit()).toEqual({ exitCode: 1, signalCode: null });
                expect(existsSync(join(applicationRoot, "storage", "framework", "server.pid"))).toBe(true);
                expect(existsSync(join(applicationRoot, "storage", "framework", "server.status.json"))).toBe(true);

                const status = await SubprocessApp.runToExit(applicationRoot, { arguments: ["server:status"] });

                status.expectExitCode(1);
                expect(status.terminalText).toContain("uncleanly");
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("an unhandled rejection, by the 'app.unhandledRejections' policy", () =>
    {
        test(
            "under the default, 'log', it is logged as an error, the server keeps serving, and a later SIGTERM exits with code 0",
            async () =>
            {
                const { app, applicationRoot } = await serveApp();

                await app.fetch("/crash/rejection");

                const entries = await entriesThrough(
                    applicationRoot,
                    "the unhandled rejection's error record",
                    (entry) => entry.context["origin"] === "unhandled-rejection"
                );
                const rejectionEntry = entries.at(-1) as LoggedEntry;

                expect(rejectionEntry.level).toBe("error");
                expect(rejectionEntry.channel).toBe("Application");
                expect(loggedErrorMessage(rejectionEntry)).toBe("crash probe: a rejection nothing awaits");
                await expectStillServing(app);

                app.signal("SIGTERM");

                expect(await app.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
                expect((await loggedEntries(applicationRoot)).filter((entry) => entry.level === "fatal")).toEqual([]);
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "under 'exit' it is fatal: logged at fatal level with its own origin, and the process exits with code 1",
            async () =>
            {
                const { app, applicationRoot } = await serveApp({ APP_UNHANDLED_REJECTIONS: "exit" });

                await app.fetch("/crash/rejection");

                expect(await app.waitForExit()).toEqual({ exitCode: 1, signalCode: null });

                const fatalEntries = (await loggedEntries(applicationRoot)).filter((entry) => entry.level === "fatal");

                expect(fatalEntries.map((entry) => entry.context["origin"])).toEqual(["unhandled-rejection"]);
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("a failure the framework had already contained", () =>
    {
        test(
            "a listener that throws as a request's scope is disposed is logged on the Container channel, and the server keeps serving",
            async () =>
            {
                const { app, applicationRoot } = await serveApp();

                expect((await app.fetch("/crash/disposal-listener")).status).toBe(200);

                const entries = await entriesThrough(
                    applicationRoot,
                    "the contained failure's error record",
                    (entry) => entry.channel === "Container" && entry.level === "error"
                );

                expect(entries.at(-1)?.message).toBe(
                    "A listener threw while a request scope was being disposed. The failure was contained, and the process continues."
                );
                await expectStillServing(app);

                app.signal("SIGTERM");

                expect(await app.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("a transport that cannot write a record immediately", () =>
    {
        test(
            "receives the fatal record of an uncaught exception before the process exits, and the log file beside it holds that record once",
            async () =>
            {
                // The transport answers NotWritten when the fatal record
                // is written, so the record can only reach its file by the
                // logger handing it to handle() from the queue, which the
                // shutdown drains before the process exits.
                const applicationRoot = await UncaughtFailuresAppFixture.compose();
                const handedLaterLogPath = join(applicationRoot, UncaughtFailuresAppFixture.HANDED_LATER_LOG_FILE);
                const app = await SubprocessApp.start(applicationRoot, {
                    env: { CRASH_PROBE_HANDED_LATER_LOG: handedLaterLogPath },
                    readiness: { kind: "http-server" },
                });

                await app.fetch("/crash/timer");

                expect(await app.waitForExit()).toEqual({ exitCode: 1, signalCode: null });

                const handedLater = (await LogFileReader.entries(handedLaterLogPath)).filter((entry) => entry.level === "fatal");

                expect(handedLater).toHaveLength(1);
                expect(handedLater[0]?.message).toBe(UNCAUGHT_EXCEPTION_MESSAGE);
                expect(handedLater[0]?.context["origin"]).toBe("uncaught-exception");
                expect(loggedErrorMessage(handedLater[0] as LoggedEntry)).toBe("crash probe: thrown in a timer");

                // The file transport wrote the record immediately, so it
                // is not handed that record a second time from the queue,
                // and no stderr line reports it as unwritten.
                const writtenToLogFile = (await loggedEntries(applicationRoot)).filter((entry) => entry.level === "fatal");

                expect(writtenToLogFile).toHaveLength(1);
                expect(app.standardError).not.toContain("What failed:");
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("a failure no log transport wrote", () =>
    {
        test(
            "with every record dropped by the log level, the rejection and the fatal exception each reach stderr as one line",
            async () =>
            {
                const { app } = await serveApp({ LOG_LEVEL: "silent" }, "status-file");

                await app.fetch("/crash/rejection");
                await waitForStandardError(app, "What failed: Error: crash probe: a rejection nothing awaits");
                await expectStillServing(app);
                await app.fetch("/crash/timer");

                expect(await app.waitForExit()).toEqual({ exitCode: 1, signalCode: null });
                expect(app.standardError).toContain(`${UNCAUGHT_EXCEPTION_MESSAGE} What failed: Error: crash probe: thrown in a timer`);
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("a fatal record the application logs itself with exit: true", () =>
    {
        test(
            "is on stderr when the process ends, though its only transport could not write it immediately and is never handed it",
            async () =>
            {
                // The process ends inside fatal(), before the queue can
                // hand the record to the transport. Only a real process
                // shows that the line written just before process.exit()
                // still reaches whatever reads stderr.
                const applicationRoot = await UncaughtFailuresAppFixture.compose();
                const handedLaterLogPath = join(applicationRoot, UncaughtFailuresAppFixture.HANDED_LATER_LOG_FILE);
                const run = await SubprocessApp.runToExit(applicationRoot, {
                    arguments: ["crash-probe:fatal-exit"],
                    env: { CRASH_PROBE_HANDED_LATER_LOG: handedLaterLogPath },
                });

                run.expectExitCode(7);
                expect(run.standardError).toContain(
                    "[Voltis][Logging] No transport wrote this FATAL record on channel 'CrashProbe' immediately, so it is " +
                    "written here: crash probe: the ledger is out of balance (RangeError: crash probe: the totals differ)\n"
                );
                expect(existsSync(handedLaterLogPath)).toBe(false);
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("console commands", () =>
    {
        test(
            "a one-shot command binds no uncaught-failure listener, so the runtime's own handling applies to it",
            async () =>
            {
                const applicationRoot = await UncaughtFailuresAppFixture.compose();
                const run = await SubprocessApp.runToExit(applicationRoot, { arguments: ["crash-probe:listeners"] });

                run.expectExitCode(0);
                expect(run.standardOutput).toContain("FIXTURE_FAILURE_LISTENERS:uncaughtException=0;unhandledRejection=0");
            },
            PROCESS_TEST_TIMEOUT_MS
        );

        test(
            "a long-running command is told of a fatal failure through onTerminationRequest(), and though it returns success the process exits with code 1",
            async () =>
            {
                const applicationRoot = await UncaughtFailuresAppFixture.compose();
                const app = await SubprocessApp.start(applicationRoot, {
                    arguments: ["crash-probe:wait"],
                    readiness: { kind: "output", fragment: "FIXTURE_COMMAND_WAITING" },
                });

                expect(await app.waitForExit()).toEqual({ exitCode: 1, signalCode: null });
                expect(app.standardOutput).toContain("FIXTURE_TERMINATION_REQUEST:fatal-failure");

                const fatalEntries = (await loggedEntries(applicationRoot)).filter((entry) => entry.level === "fatal");

                expect(fatalEntries.map((entry) => loggedErrorMessage(entry))).toEqual([
                    "crash probe: thrown while a long-running command waits",
                ]);
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });

    describe("the test runner", () =>
    {
        slowTest(
            "still fails a test that leaves a stray rejection while an application is served in-process, so the framework's listener never hides one from a suite",
            async () =>
            {
                const applicationRoot = await UncaughtFailuresAppFixture.compose();
                const run = await SubprocessApp.runToExit(applicationRoot, {
                    // `bun test <file>`: the canary is a test file the child runner runs.
                    entry: "test",
                    arguments: ["./stray-rejection.canary.ts"],
                });

                run.expectExitCode(1);
                expect(run.terminalText).toContain("canary: a rejection nothing awaits, inside a served application");
                expect(run.terminalText).toContain("0 pass");
            },
            PROCESS_TEST_TIMEOUT_MS
        );
    });
});
