import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";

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
 * variable a case sets, then serves, exits or waits as its arguments say.
 */
const PROBE_MAIN = `
const commandLine = process.argv.slice(2);

console.log("argv:" + JSON.stringify(commandLine));
console.log("probe-variable:" + (process.env.VOLTIS_SUBPROCESS_PROBE ?? "<unset>"));
console.log("path-inherited:" + (process.env.PATH !== undefined));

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

if (commandLine.includes("--serve"))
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

        test("the arguments follow main.ts on the command line, in order", async () =>
        {
            const app = await SubprocessApp.start(await composer.compose("probe-app"), {
                arguments: ["queue:work", "--queue=documents,default", "--max-jobs=1"],
                readiness: { kind: "output", fragment: "waiting-for-a-signal" },
            });

            expect(app.standardOutput).toContain('argv:["queue:work","--queue=documents,default","--max-jobs=1"]');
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

    describe("the environment the child gets", () =>
    {
        test("only PATH, HOME and TMPDIR are inherited, with the variables a case gives layered over them", async () =>
        {
            const previousValue = process.env.VOLTIS_SUBPROCESS_PROBE;

            // Set in the runner's own environment, where an inherited
            // environment would carry it to the child.
            process.env.VOLTIS_SUBPROCESS_PROBE = "from-the-runner";

            try
            {
                const withoutOverride = await SubprocessApp.start(await composer.compose("probe-app"), {
                    readiness: { kind: "output", fragment: "waiting-for-a-signal" },
                });
                const withOverride = await SubprocessApp.start(await composer.compose("probe-app"), {
                    env: { VOLTIS_SUBPROCESS_PROBE: "from-the-case" },
                    readiness: { kind: "output", fragment: "waiting-for-a-signal" },
                });

                expect(withoutOverride.standardOutput).toContain("probe-variable:<unset>");
                expect(withoutOverride.standardOutput).toContain("path-inherited:true");
                expect(withOverride.standardOutput).toContain("probe-variable:from-the-case");
            }
            finally
            {
                if (previousValue === undefined)
                {
                    delete process.env.VOLTIS_SUBPROCESS_PROBE;
                }
                else
                {
                    process.env.VOLTIS_SUBPROCESS_PROBE = previousValue;
                }
            }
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
