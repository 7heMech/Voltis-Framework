import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Application } from "@voltis/modules/System/Application";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { db } from "@voltis/modules/Database/Helpers/db";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * The two channels over a live database, driven the way an operator
 * drives them: `bun main.ts serve` spawned as a real OS process (the
 * startup box is that process's own stdout), a route dispatching a
 * console command in-process through `callCommand`, and the one-shot
 * close story — a spawned command that settles, drains the pools, and
 * must then exit on its own because nothing (pool socket, reaper
 * timer) may still hold the event loop.
 *
 * The spawn helper here is deliberately LOCAL: the feature tier's
 * `Support/` classes belong to that tier and are never imported across
 * tiers. Runs only under the open gate (`bun run test:database:live`);
 * under `test:all` every case skips and the hooks return before any
 * socket or child process.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "serve_command" });

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-database-live-app-",
});

// Every application a test booted IN-PROCESS, so the afterEach can
// guarantee a settled shutdown even when a test fails midway.
const applicationsAwaitingTeardown = new Set<Application>();

/**
 * One spawned fixture process. Both pipes are pumped from the moment
 * of spawn (a full pipe would block the child's next write and read as
 * a hang), every wait is bounded, and a static registry lets the
 * teardown guarantee no child outlives its test.
 */
class SpawnedLiveApp
{
    private static readonly activeProcesses = new Set<SpawnedLiveApp>();

    private static readonly OUTPUT_WAIT_TIMEOUT_MS: number = 30_000;
    private static readonly EXIT_WAIT_TIMEOUT_MS: number = 30_000;
    // After a SIGKILL only pipe draining remains, so the wait is tight.
    private static readonly KILL_WAIT_TIMEOUT_MS: number = 5_000;

    private readonly childProcess: Bun.Subprocess<"ignore", "pipe", "pipe">;
    private capturedStandardOutput: string = "";
    private capturedStandardError: string = "";

    private constructor(childProcess: Bun.Subprocess<"ignore", "pipe", "pipe">)
    {
        this.childProcess = childProcess;
        void this.pumpStream(childProcess.stdout, (text) => { this.capturedStandardOutput += text; });
        void this.pumpStream(childProcess.stderr, (text) => { this.capturedStandardError += text; });
    }

    /**
     * Spawn `bun main.ts <arguments…>` inside a composed live-app root.
     * The environment is hermetic (PATH/HOME/TMPDIR only) — the
     * composed root's own config files decide everything the child
     * boots, never an ambient shell variable.
     */
    public static start(composedRoot: string, commandArguments: readonly string[]): SpawnedLiveApp
    {
        const spawnEnvironment: Record<string, string> = {};

        for (const variableName of ["PATH", "HOME", "TMPDIR"])
        {
            const inheritedValue = Bun.env[variableName];

            if (inheritedValue !== undefined)
            {
                spawnEnvironment[variableName] = inheritedValue;
            }
        }

        const childProcess = Bun.spawn({
            cmd: ["bun", "main.ts", ...commandArguments],
            cwd: composedRoot,
            env: spawnEnvironment,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
        });

        const spawnedApp = new SpawnedLiveApp(childProcess);
        SpawnedLiveApp.activeProcesses.add(spawnedApp);

        return spawnedApp;
    }

    public standardOutput(): string
    {
        return this.capturedStandardOutput;
    }

    /** Wait (bounded) until the child's stdout contains `expectedText`. */
    public async waitForStandardOutput(expectedText: string): Promise<void>
    {
        const deadline = performance.now() + SpawnedLiveApp.OUTPUT_WAIT_TIMEOUT_MS;

        while (performance.now() < deadline)
        {
            if (this.capturedStandardOutput.includes(expectedText))
            {
                return;
            }

            await Bun.sleep(20);
        }

        throw new Error(
            `Timed out waiting for the spawned app's stdout to contain ${JSON.stringify(expectedText)}. `
            + this.describeCapturedOutput()
        );
    }

    /** SIGTERM the child and wait (bounded) for its graceful exit code. */
    public async terminate(): Promise<number>
    {
        this.childProcess.kill("SIGTERM");

        return this.awaitExitWithin(SpawnedLiveApp.EXIT_WAIT_TIMEOUT_MS, "after SIGTERM");
    }

    /**
     * Wait (bounded) for the child to exit WITHOUT any signal — the
     * close-story shape, where a settled one-shot command must leave
     * nothing holding the event loop open.
     */
    public async waitForNaturalExit(): Promise<number>
    {
        return this.awaitExitWithin(SpawnedLiveApp.EXIT_WAIT_TIMEOUT_MS, "with no signal sent");
    }

    /** SIGKILL every child a test left running — the teardown backstop. */
    public static async killAll(): Promise<void>
    {
        const survivors = [...SpawnedLiveApp.activeProcesses];
        SpawnedLiveApp.activeProcesses.clear();

        for (const survivor of survivors)
        {
            if (survivor.childProcess.killed === false)
            {
                survivor.childProcess.kill("SIGKILL");
            }
        }

        await Promise.all(survivors.map(async (survivor) => {
            await Promise.race([
                survivor.childProcess.exited,
                Bun.sleep(SpawnedLiveApp.KILL_WAIT_TIMEOUT_MS),
            ]);
        }));
    }

    private async awaitExitWithin(timeoutMs: number, waitDescription: string): Promise<number>
    {
        const exitCode = await Promise.race([
            this.childProcess.exited,
            Bun.sleep(timeoutMs).then(() => null),
        ]);

        if (exitCode === null)
        {
            this.childProcess.kill("SIGKILL");
            await Promise.race([this.childProcess.exited, Bun.sleep(SpawnedLiveApp.KILL_WAIT_TIMEOUT_MS)]);

            throw new Error(
                `The spawned app (pid ${this.childProcess.pid}) did not exit within ${timeoutMs}ms `
                + `${waitDescription} — SIGKILLed. ` + this.describeCapturedOutput()
            );
        }

        SpawnedLiveApp.activeProcesses.delete(this);

        return exitCode;
    }

    private async pumpStream(stream: ReadableStream<Uint8Array>, appendText: (text: string) => void): Promise<void>
    {
        const decoder = new TextDecoder();

        for await (const chunk of stream)
        {
            appendText(decoder.decode(chunk, { stream: true }));
        }

        appendText(decoder.decode());
    }

    private describeCapturedOutput(): string
    {
        return `stdout:\n${this.capturedStandardOutput}\nstderr:\n${this.capturedStandardError}`;
    }
}

function databaseConfigSource(databaseConfig: DatabaseConfigShape): string
{
    return "// Composed over `live-app` as `config/database.ts` (generated from the live harness coordinates).\n"
        + "import type { DatabaseConfigShape } from \"@voltis/modules/Database/Config/DatabaseConfig\";\n\n"
        + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`;
}

function singleEntryConfig(applicationName: string): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "warn",
        connections: {
            primary: harness.connectionConfigEntry({ applicationName: applicationName }),
        },
    };
}

/**
 * Compose the live-app with a generated `config/database.ts`. Passing
 * `null` keeps the base fixture's file — the explicit no-database
 * state (`default: null`, no entries, boot check off).
 */
function composeLiveApp(
    databaseConfig: DatabaseConfigShape | null,
    extraOverrides: Readonly<Record<string, { readonly copyFrom: string }>> = {}
): Promise<string>
{
    return composer.compose("live-app", {
        ...(databaseConfig === null
            ? {}
            : { "config/database.ts": { inlineSource: databaseConfigSource(databaseConfig) } }),
        ...extraOverrides,
    });
}

function productionAppConfigOverride(): { readonly copyFrom: string }
{
    return {
        copyFrom: fileURLToPath(new URL("../fixtures/live-app/overrides/app-production.ts", import.meta.url)),
    };
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () => {
    await harness.stop();
});

describe("serve and console channels against voltis_test", () => {
    beforeEach(() => {
        resetFrameworkGlobals();
    });

    // Hook registration order is teardown order: children die first
    // (they serve from composed roots), in-process apps settle second,
    // roots are removed third, and the globals sweep runs last.
    afterEach(async () => {
        await SpawnedLiveApp.killAll();
    });

    afterEach(async () => {
        const pendingTeardowns = [...applicationsAwaitingTeardown].map(
            (application) => application.shutdown()
        );

        applicationsAwaitingTeardown.clear();
        await Promise.all(pendingTeardowns);
    });

    afterEach(async () => {
        await FixtureComposer.removeAll();
    });

    afterEach(() => {
        resetFrameworkGlobals();
    });

    describe("the serve startup box", () => {
        liveTest("a spawned serve renders the connected Database line with the server's own version", async () => {
            const composedRoot = await composeLiveApp(singleEntryConfig("voltis-live-serve-box"));
            const spawnedApp = SpawnedLiveApp.start(composedRoot, ["serve"]);

            // "Press Ctrl+C to stop" is the box's LAST line — once it
            // has arrived, every Database line above it has too.
            await spawnedApp.waitForStandardOutput("Press Ctrl+C to stop");

            const startupOutput = spawnedApp.standardOutput();
            expect(startupOutput).toContain("primary — PostgreSQL");
            expect(startupOutput).toContain("— connected (");
            expect(startupOutput).not.toContain("(unencrypted)");
            expect(startupOutput).not.toContain("unreachable");

            expect(await spawnedApp.terminate()).toBe(0);
        });

        liveTest("a production boot over a plaintext link renders the (unencrypted) suffix on its connected line", async () => {
            const composedRoot = await composeLiveApp(
                singleEntryConfig("voltis-live-serve-plaintext"),
                { "config/app.ts": productionAppConfigOverride() }
            );
            const spawnedApp = SpawnedLiveApp.start(composedRoot, ["serve"]);

            await spawnedApp.waitForStandardOutput("Press Ctrl+C to stop");

            const startupOutput = spawnedApp.standardOutput();
            expect(startupOutput).toContain("— connected (");
            expect(startupOutput).toContain(" (unencrypted)");

            expect(await spawnedApp.terminate()).toBe(0);
        });

        liveTest("a no-database app's box says 'not configured' — the story is never simply omitted", async () => {
            // null keeps the base fixture's config/database.ts: the
            // explicit no-database state.
            const composedRoot = await composeLiveApp(null);
            const spawnedApp = SpawnedLiveApp.start(composedRoot, ["serve"]);

            await spawnedApp.waitForStandardOutput("Press Ctrl+C to stop");

            expect(spawnedApp.standardOutput()).toContain("not configured");

            expect(await spawnedApp.terminate()).toBe(0);
        });

        liveTest("bootCheck 'off' renders each connection's off line without opening a socket to it", async () => {
            const offConfig: DatabaseConfigShape = {
                default: "primary",
                bootCheck: "off",
                connections: {
                    primary: harness.connectionConfigEntry({ applicationName: "voltis-live-serve-off" }),
                },
            };
            const spawnedApp = SpawnedLiveApp.start(await composeLiveApp(offConfig), ["serve"]);

            await spawnedApp.waitForStandardOutput("Press Ctrl+C to stop");

            expect(spawnedApp.standardOutput()).toContain("primary — bootCheck off");
            expect(spawnedApp.standardOutput()).not.toContain("connected (");

            expect(await spawnedApp.terminate()).toBe(0);
        });

        liveTest("an unreachable target under 'warn' renders the continuing line — and the serve stays up", async () => {
            // Port 1 on loopback answers with an immediate
            // ECONNREFUSED, so the unreachable verdict needs no server
            // and no timeout wait.
            const unreachableConfig: DatabaseConfigShape = {
                default: "primary",
                bootCheck: "warn",
                connections: {
                    primary: harness.connectionConfigEntry({ port: 1 }),
                },
            };
            const spawnedApp = SpawnedLiveApp.start(await composeLiveApp(unreachableConfig), ["serve"]);

            // The box arriving at all IS the warn-mode posture: an
            // unreachable database gains visibility, never friction.
            await spawnedApp.waitForStandardOutput("Press Ctrl+C to stop");

            expect(spawnedApp.standardOutput()).toContain("primary — unreachable — continuing (bootCheck: warn):");

            expect(await spawnedApp.terminate()).toBe(0);
        });
    });

    describe("a route dispatching a console command in-process", () => {
        liveTest("the served route and the command it calls ride ONE pool of ONE manager", async () => {
            const composedRoot = await composeLiveApp(singleEntryConfig("voltis-live-channel-shared"));

            const application = new Application({ basePath: composedRoot });
            applicationsAwaitingTeardown.add(application);

            // Phase 1 of the logger bootstrap is console-only; silence
            // it so the boot's pre-config narrative stays out of the
            // runner output — the fixture's null transport takes over
            // at config load.
            getGlobalLogger().setLevel(LogLevel.SILENT);

            await application.boot();
            application.run();

            const response = await fetch(`${application.serverUrl}/database/command-roundtrip`);
            expect(response.status).toBe(200);

            // routeProbeValue proves the HTTP handler queried the live
            // database; commandExitCode proves the in-process console
            // dispatch succeeded; writeCreatedTotal proves both rode
            // one physical connection of one shared pool.
            expect(await response.json()).toEqual({
                routeProbeValue: 42,
                commandExitCode: 0,
                writeCreatedTotal: 1,
            });

            // The same manager is visible from the test process — the
            // boot was in-process — so the counters can be re-read
            // after the response settled: still one creation, nothing
            // left checked out.
            const manager = await application.container.resolve(DatabaseManager);
            expect(manager.connection()).toBe(db());
            expect(db().stats().write).toMatchObject({ createdTotal: 1, inUse: 0 });
        });
    });

    describe("the one-shot close story", () => {
        liveTest("a spawned database command settles, drains, and the process exits on its own", async () => {
            const composedRoot = await composeLiveApp(singleEntryConfig("voltis-live-one-shot"));
            const spawnedApp = SpawnedLiveApp.start(composedRoot, ["db:probe"]);

            // No signal is ever sent: after the command settles and the
            // fixture entry awaits shutdown(), a drained pool and an
            // unref'd reaper must leave NOTHING holding the event loop.
            const exitCode = await spawnedApp.waitForNaturalExit();

            expect(exitCode).toBe(0);
            expect(spawnedApp.standardOutput()).toContain("DB_PROBE_OK:42");
            expect(spawnedApp.standardOutput()).toContain("LIVE_APP_COMMAND_SETTLED:0");
        });

        liveTest("a spawned TRANSACTION-running command commits, fires its hook, and still exits on its own — no retry timer or hook queue holds the process", async () => {
            await harness.adminExecuteRaw(
                "create table voltis_live_trx_probe (source text not null, backend_pid int not null)"
            );
            const composedRoot = await composeLiveApp(singleEntryConfig("voltis-live-one-shot-trx"));
            const spawnedApp = SpawnedLiveApp.start(composedRoot, ["db:trx-probe"]);

            const exitCode = await spawnedApp.waitForNaturalExit();

            expect(exitCode).toBe(0);
            expect(spawnedApp.standardOutput()).toContain("DB_TRX_PROBE_OK:1");
            expect(spawnedApp.standardOutput()).toContain("DB_TRX_PROBE_HOOK_RAN");
            expect(spawnedApp.standardOutput()).toContain("LIVE_APP_COMMAND_SETTLED:0");

            // The one-shot's transaction was a real commit — its row
            // survived the process.
            const committedView = await harness.adminExecute("select source from voltis_live_trx_probe");
            expect(committedView.rows).toEqual([{ source: "command" }]);
        });
    });
});
