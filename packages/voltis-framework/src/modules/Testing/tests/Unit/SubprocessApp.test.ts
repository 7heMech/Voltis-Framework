import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FixtureComposer } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";

/**
 * The spawn primitive every process suite shares: the feature tier's signal
 * and server-control suites, and the queue's worker and supervisor suites.
 * It runs here against a script with no framework in it, written to a temp
 * directory, so each case costs one `bun` start and proves the harness
 * alone: the command line it passes, what it waits for, its hermetic
 * environment, and the teardown no suite can observe from inside its own
 * cases.
 */

/**
 * A stand-in for an app's `main.ts`: it reports its arguments and the one
 * variable a case sets, writes a line to stderr and sleeps when asked to,
 * then serves, exits or waits as its arguments say. Asked to, it writes
 * the server status file an app writes once it binds, in the shape the
 * framework's reader accepts.
 */
const PROBE_MAIN = `
import { mkdirSync, writeFileSync } from "node:fs";

const commandLine = process.argv.slice(2);

function writeServerStatusFile(pid, url, port)
{
    const now = new Date().toISOString();

    mkdirSync("storage/framework", { recursive: true });
    writeFileSync("storage/framework/server.status.json", JSON.stringify({
        pid: pid, startedAt: now, heartbeatAt: now, hostname: "127.0.0.1", port: port, url: url,
        appName: "probe", environment: "testing", requestsServed: 0, activeRequests: 0,
        resolvedShutdownTimeoutMs: 1000, entry: "main.ts", logFiles: [],
    }));
}

console.log("argv:" + JSON.stringify(commandLine));
console.log("probe-variable:" + (process.env.VOLTIS_SUBPROCESS_PROBE ?? "<unset>"));
console.log("environment-names:" + JSON.stringify(Object.keys(process.env).sort()));

const stderrArgument = commandLine.find((argument) => argument.startsWith("--stderr-line="));

if (stderrArgument !== undefined)
{
    console.error(stderrArgument.slice("--stderr-line=".length));
}

const sleepArgument = commandLine.find((argument) => argument.startsWith("--sleep-before-exit="));

if (sleepArgument !== undefined)
{
    await Bun.sleep(Number(sleepArgument.slice("--sleep-before-exit=".length)));
}

const exitArgument = commandLine.find((argument) => argument.startsWith("--exit="));

if (exitArgument !== undefined)
{
    console.log("exiting");
    process.exit(Number(exitArgument.slice("--exit=".length)));
}

const lateLineArgument = commandLine.find((argument) => argument.startsWith("--exit-leaving-late-line="));

if (lateLineArgument !== undefined)
{
    // A process this one starts writes the line through the stdout pipe it
    // inherits, after this one has exited, so the line arrives after the exit.
    const lateLine = lateLineArgument.slice("--exit-leaving-late-line=".length);

    Bun.spawn(
        [process.execPath, "-e", "await Bun.sleep(200); console.log(" + JSON.stringify(lateLine) + ");"],
        { stdout: "inherit", stderr: "inherit" }
    );
    process.exit(0);
}

if (commandLine.includes("--serve-with-status-file"))
{
    // A status file an earlier run left, naming another process, then this
    // process's own, with the address written as a server listening on
    // every address records it. The probe prints no server line.
    writeServerStatusFile(1, "http://127.0.0.1:4321/", 4321);
    await Bun.sleep(300);

    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("served") });

    writeServerStatusFile(process.pid, "http://0.0.0.0:" + server.port + "/", server.port);
}
else if (commandLine.includes("--serve"))
{
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("served") });

    console.log("HTTP server started on 127.0.0.1:" + server.port);
}
else
{
    console.log("waiting-for-a-signal");
}

process.on("SIGTERM", () =>
{
    console.log("heard SIGTERM");
    process.exit(0);
});

setInterval(() => {}, 1_000);
`;

/** Where the probe app keeps a second script, as an app keeps the bundle `voltis build` writes. */
const PROBE_BUNDLE_ENTRY: string = "dist/probe-bundle.js";

/**
 * A stand-in for a built app's bundle: it says which script ran, from
 * which folder and with which arguments, then exits.
 */
const PROBE_BUNDLE = `
console.log("entry:probe-bundle");
console.log("cwd:" + process.cwd());
console.log("argv:" + JSON.stringify(process.argv.slice(2)));
`;

/** Where the probe app keeps a program of its own, as an app keeps the executable `voltis build --compile` writes. */
const PROBE_EXECUTABLE_PATH: string = "dist/probe-executable";

/**
 * A stand-in for a built app's executable: a program the system runs
 * by itself, with no `bun` before it. It says that it ran, from which
 * folder and with which arguments, then exits.
 */
const PROBE_EXECUTABLE = `#!/bin/sh
echo "program:probe-executable"
echo "cwd:$(pwd -P)"
echo "argv:$*"
`;

/**
 * The probe app's `package.json`, written into a scenario of its own so
 * no other case's app has one: a script that says it ran, which
 * `bun run` gives the arguments after its name.
 */
const PROBE_PACKAGE_MANIFEST = JSON.stringify({
    name: "probe-scripts-app",
    private: true,
    scripts: { "probe-script": "echo script:probe-script" },
});

let fixturesRootPath: string;
let composer: FixtureComposer;

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

beforeAll(async () =>
{
    fixturesRootPath = await mkdtemp(joinPath(tmpdir(), "voltis-subprocess-app-test-"));
    composer = new FixtureComposer({
        fixturesRootPath: fixturesRootPath,
        temporaryDirectoryPrefix: "voltis-subprocess-app-composed-",
    });

    await writeFixtureFile(joinPath(fixturesRootPath, "probe-app", "main.ts"), PROBE_MAIN);
    await writeFixtureFile(joinPath(fixturesRootPath, "probe-app", PROBE_BUNDLE_ENTRY), PROBE_BUNDLE);
    await writeFixtureFile(joinPath(fixturesRootPath, "probe-app", PROBE_EXECUTABLE_PATH), PROBE_EXECUTABLE);
    await chmod(joinPath(fixturesRootPath, "probe-app", PROBE_EXECUTABLE_PATH), 0o755);
    await writeFixtureFile(joinPath(fixturesRootPath, "probe-scripts-app", "main.ts"), PROBE_MAIN);
    await writeFixtureFile(joinPath(fixturesRootPath, "probe-scripts-app", "package.json"), PROBE_PACKAGE_MANIFEST);
});

afterAll(async () =>
{
    await rm(fixturesRootPath, { recursive: true, force: true });
});

describe("SubprocessApp", () =>
{
    SubprocessApp.installTeardown();

    describe("what start() passes and waits for", () =>
    {
        test("the HTTP server readiness, the default, waits for the server line and serves from the port it names", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), { arguments: ["--serve"] });
            const response = await app.fetch("/");

            expect(app.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
            expect(await response.text()).toBe("served");
        });

        test("the status-file readiness waits for the status file naming this process, passing over one an earlier run left, and serves from the address it names, for an app that prints no server line", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["--serve-with-status-file"],
                readiness: { kind: "status-file" },
            });
            const response = await app.fetch("/");

            expect(app.standardOutput).not.toContain("HTTP server started");
            expect(app.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
            expect(app.baseUrl).not.toBe("http://127.0.0.1:4321");
            expect(await response.text()).toBe("served");
        });

        test("a status-file readiness the app exits before writing it fails start(), saying it exited before it served", async () =>
        {
            const start = SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["--exit=3"],
                readiness: { kind: "status-file" },
            });

            await expect(start).rejects.toThrow("The spawned fixture app exited before it started serving");
            await expect(start).rejects.toThrow("exiting");
        });

        test("the arguments follow main.ts on the command line, in order", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["queue:work", "--queue=documents,default", "--max-jobs=1"],
                readiness: { kind: "output", fragment: "waiting-for-a-signal" },
            });

            expect(app.standardOutput).toContain('argv:["queue:work","--queue=documents,default","--max-jobs=1"]');
        });

        test("an entry runs that script in place of main.ts, from the application root, with the arguments after it", async () =>
        {
            const applicationRoot = await composer.compose("probe-app");
            const app = await SubprocessApp.start(applicationRoot, {
                entry: PROBE_BUNDLE_ENTRY,
                arguments: ["queue:work", "--max-jobs=1"],
                readiness: { kind: "output", fragment: "entry:probe-bundle" },
            });

            expect(await app.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(app.standardOutput).toContain(`cwd:${realpathSync(applicationRoot)}`);
            expect(app.standardOutput).toContain('argv:["queue:work","--max-jobs=1"]');
            // main.ts writes this line first, so its absence shows main.ts never ran.
            expect(app.standardOutput).not.toContain("probe-variable:");
        });

        test("an executable is run by itself, in place of bun and an entry, from the application root, with the arguments after it", async () =>
        {
            const applicationRoot = await composer.compose("probe-app");
            const app = await SubprocessApp.start(applicationRoot, {
                executable: PROBE_EXECUTABLE_PATH,
                arguments: ["serve", "--port=0"],
                readiness: { kind: "output", fragment: "program:probe-executable" },
            });

            expect(await app.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(app.standardOutput).toContain(`cwd:${realpathSync(applicationRoot)}`);
            expect(app.standardOutput).toContain("argv:serve --port=0");
            // main.ts writes this line first, so its absence shows bun never ran it.
            expect(app.standardOutput).not.toContain("probe-variable:");
        });

        test("an executable given beside an entry is refused before anything is spawned, naming both", async () =>
        {
            const applicationRoot = await composer.compose("probe-app");
            const failure = await FailureCapture.rejection(async () => await SubprocessApp.start(applicationRoot, {
                executable: PROBE_EXECUTABLE_PATH,
                entry: PROBE_BUNDLE_ENTRY,
            }));

            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).message).toContain(`the executable "${PROBE_EXECUTABLE_PATH}" and the entry "${PROBE_BUNDLE_ENTRY}"`);
        });

        test("a Bun command given beside an entry is refused before anything is spawned, naming both", async () =>
        {
            const applicationRoot = await composer.compose("probe-scripts-app");
            const failure = await FailureCapture.rejection(async () => await SubprocessApp.start(applicationRoot, {
                entry: PROBE_BUNDLE_ENTRY,
                bunCommand: "run",
            }));

            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).message).toContain(`the entry "${PROBE_BUNDLE_ENTRY}" and the Bun command "run"`);
        });

        test("an output readiness resolves once its fragment is written, and gives the app no address", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                readiness: { kind: "output", fragment: "waiting-for-a-signal" },
            });

            expect(app.standardOutput).toContain("waiting-for-a-signal");
            expect(() => app.baseUrl).toThrow("only an app started with the http-server readiness");
        });

        test("an output readiness the app exits before writing fails start(), naming the fragment and the output", async () =>
        {
            const start = SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["--exit=3"],
                readiness: { kind: "output", fragment: "a line this app never writes" },
            });

            await expect(start).rejects.toThrow(
                'The spawned fixture app exited before it wrote "a line this app never writes"'
            );
            await expect(start).rejects.toThrow("exiting");
        });

        // Regression: the waits judged the output as soon as the child's exit
        // was seen, while its pipes could still hold what it wrote last, so a
        // line written just before the exit was reported as never written,
        // under load, and left out of the failure message.
        test("an output readiness reads what the pipes still hold once the app has exited, so a line that arrives after the exit counts", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["--exit-leaving-late-line=ready-after-the-exit"],
                readiness: { kind: "output", fragment: "ready-after-the-exit" },
            });

            expect(app.standardOutput).toContain("ready-after-the-exit");
        });

        test("the http-server readiness does the same, so a server line that arrives after the exit is read, with its address", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["--exit-leaving-late-line=HTTP server started on 127.0.0.1:4321"],
            });

            expect(app.baseUrl).toBe("http://127.0.0.1:4321");
        });

        test("waitForStandardOutput() does the same once the app has exited", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["--exit-leaving-late-line=written-after-the-exit"],
                readiness: { kind: "spawned" },
            });

            await app.waitForStandardOutput("written-after-the-exit");

            expect(app.standardOutput).toContain("written-after-the-exit");
        });

        test("the spawned readiness resolves at once, so a test can wait for an app that only exits", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["--exit=7"],
                readiness: { kind: "spawned" },
            });

            expect(await app.waitForExit()).toEqual({ exitCode: 7, signalCode: null });
            expect(app.standardOutput).toContain("exiting");
        });

        test("a relative application root is refused before anything is spawned", async () =>
        {
            await expect(SubprocessApp.start("relative/app")).rejects.toThrow("needs an absolute application root");
        });
    });

    describe("signals and exits", () =>
    {
        test("a signal reaches the app, and waitForExit() resolves with its own exit code and its last lines", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                readiness: { kind: "output", fragment: "waiting-for-a-signal" },
            });

            app.signal("SIGTERM");

            expect(await app.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(app.standardOutput).toContain("heard SIGTERM");
        });

        test("pid is the spawned process's own, which a test can signal alone", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                readiness: { kind: "output", fragment: "waiting-for-a-signal" },
            });

            process.kill(app.pid, "SIGKILL");

            expect(await app.waitForExit()).toEqual({ exitCode: null, signalCode: "SIGKILL" });
        });
    });

    describe("runToExit() and waitForFinishedRun(): a command run until it exits", () =>
    {
        test("runToExit() passes the arguments and environment, waits for the exit, and hands back the exit, both streams and the pid", async () =>
        {
            const run = await SubprocessApp.runToExit(await composer.compose("probe-app"), {
                arguments: ["--stderr-line=written-to-stderr", "--exit=4"],
                env: { VOLTIS_SUBPROCESS_PROBE: "from-the-run" },
            });

            expect(run.exit).toEqual({ exitCode: 4, signalCode: null });
            expect(run.standardOutput).toContain('argv:["--stderr-line=written-to-stderr","--exit=4"]');
            expect(run.standardOutput).toContain("probe-variable:from-the-run");
            expect(run.standardOutput).toContain("exiting");
            expect(run.standardError).toContain("written-to-stderr");
            // Its own line is on stderr only; stdout names it only inside the argv line.
            expect(run.standardOutput.split("\n")).not.toContain("written-to-stderr");
            expect(() => process.kill(run.pid, 0)).toThrow();
        });

        // A child inherits the environment the runner started with, never a
        // variable set since, so the case reads the names the child got,
        // which an inherited environment would fill with the runner's own.
        test("runToExit() gives the child the same hermetic environment start() does: PATH, HOME and TMPDIR, and the variables the run names", async () =>
        {
            const run = await SubprocessApp.runToExit(await composer.compose("probe-app"), {
                arguments: ["--exit=0"],
                env: { VOLTIS_SUBPROCESS_PROBE: "from-the-run" },
            });
            const allowedNames = ["HOME", "PATH", "TMPDIR", "VOLTIS_SUBPROCESS_PROBE"];
            const namesLine = run.standardOutput.split("\n").find((line) => line.startsWith("environment-names:")) ?? "";
            const childNames = JSON.parse(namesLine.slice("environment-names:".length)) as readonly string[];

            expect(Object.keys(Bun.env).some((name) => allowedNames.includes(name) === false)).toBe(true);
            expect(childNames.filter((name) => allowedNames.includes(name) === false)).toEqual([]);
            expect(childNames).toContain("PATH");
            expect(childNames).toContain("VOLTIS_SUBPROCESS_PROBE");
        });

        test("runToExit() passes its entry on, so a run of a built bundle spawns that script and hands back what it wrote", async () =>
        {
            const run = await SubprocessApp.runToExit(await composer.compose("probe-app"), {
                entry: PROBE_BUNDLE_ENTRY,
                arguments: ["mail:prune"],
            });

            expect(run.exit).toEqual({ exitCode: 0, signalCode: null });
            expect(run.standardOutput).toContain("entry:probe-bundle");
            expect(run.standardOutput).toContain('argv:["mail:prune"]');
            expect(run.standardOutput).not.toContain("probe-variable:");
        });

        test("runToExit() passes a Bun command on, so `bun run` runs a script of the app's package.json, with the arguments after its name", async () =>
        {
            const run = await SubprocessApp.runToExit(await composer.compose("probe-scripts-app"), {
                bunCommand: "run",
                arguments: ["probe-script", "--from-the-run"],
            });

            expect(run.exit).toEqual({ exitCode: 0, signalCode: null });
            expect(run.standardOutput).toContain("script:probe-script --from-the-run");
            // main.ts writes this line first, so its absence shows bun ran the script, not main.ts.
            expect(run.standardOutput).not.toContain("probe-variable:");
        });

        test("the elapsed time runs from the spawn to the drained exit, so it covers everything the process did", async () =>
        {
            const applicationRoot = await composer.compose("probe-app");
            const calledAtMs = performance.now();
            const run = await SubprocessApp.runToExit(applicationRoot, {
                arguments: ["--sleep-before-exit=300", "--exit=0"],
            });
            const returnedAtMs = performance.now();

            expect(run.elapsedMs).toBeGreaterThanOrEqual(300);
            expect(run.elapsedMs).toBeLessThanOrEqual(returnedAtMs - calledAtMs);
        });

        test("a run whose process outlives its exit timeout fails, naming the surviving pid and showing what it wrote", async () =>
        {
            const failure = await FailureCapture.rejection(
                async () => await SubprocessApp.runToExit(await composer.compose("probe-app"), { exitTimeoutMs: 200 }),
                Error
            );

            expect(failure.message).toMatch(/^Timed out waiting for the app to exit: pid \d+ had not exited/u);
            expect(failure.message).toContain("waiting-for-a-signal");
        });

        test("a line written just before the exit is in the run, since the run is handed back only once the output has drained", async () =>
        {
            const run = await SubprocessApp.runToExit(await composer.compose("probe-app"), {
                arguments: ["--exit-leaving-late-line=written-after-the-exit"],
            });

            expect(run.exit).toEqual({ exitCode: 0, signalCode: null });
            expect(run.standardOutput).toContain("written-after-the-exit");
        });

        test("waitForFinishedRun() hands back the run of an app a case started and stopped itself, with its pid and the elapsed time since the spawn", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                readiness: { kind: "output", fragment: "waiting-for-a-signal" },
            });

            await Bun.sleep(150);
            app.signal("SIGTERM");

            const run = await app.waitForFinishedRun();

            expect(run.pid).toBe(app.pid);
            expect(run.exit).toEqual({ exitCode: 0, signalCode: null });
            expect(run.standardOutput).toContain("heard SIGTERM");
            expect(run.elapsedMs).toBeGreaterThanOrEqual(150);
        });

        test("the run's expectExitCode() fails for a process a signal ended, showing what it wrote", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["--stderr-line=last-words"],
                readiness: { kind: "output", fragment: "waiting-for-a-signal" },
            });

            process.kill(app.pid, "SIGKILL");

            const run = await app.waitForFinishedRun();
            const failure = FailureCapture.thrown(() => run.expectExitCode(0), Error);

            expect(run.exit).toEqual({ exitCode: null, signalCode: "SIGKILL" });
            expect(failure.message).toContain("waiting-for-a-signal");
            expect(failure.message).toContain("last-words");
        });
    });

    // The cross-test variables below are the mechanism, not an accident: the
    // contract under test is that nothing survives from one test to the
    // next. Bun runs a file's tests in declaration order, so by the time the
    // second case starts, the teardown afterEach for the first has run.
    describe("installTeardown(): nothing a case started outlives it", () =>
    {
        let rootAwaitingTeardown: string | null = null;
        let pidAwaitingTeardown: number | null = null;

        test("a case leaves an app running in a composed root", async () =>
        {
            rootAwaitingTeardown = await composer.compose("probe-app");

            const app = await SubprocessApp.start(rootAwaitingTeardown, {
                readiness: { kind: "output", fragment: "waiting-for-a-signal" },
            });

            pidAwaitingTeardown = app.pid;

            expect(existsSync(rootAwaitingTeardown)).toBe(true);
        });

        test("the teardown after it killed the app and removed the composed root", () =>
        {
            // Guards the pin itself: if the first case never ran, this fails
            // here rather than passing with nothing checked.
            expect(rootAwaitingTeardown).not.toBeNull();
            expect(pidAwaitingTeardown).not.toBeNull();

            expect(existsSync(rootAwaitingTeardown as string)).toBe(false);
            expect(() => process.kill(pidAwaitingTeardown as number, 0)).toThrow();
        });
    });
});
