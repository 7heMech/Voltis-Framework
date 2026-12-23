import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { DevelopmentPidFile } from "#voltis/modules/Console/Development/DevelopmentPidFile";
import { DevelopmentSupervisor } from "#voltis/modules/Console/Development/DevelopmentSupervisor";
import type { DevelopmentProcessEnvironmentOutcome } from "#voltis/modules/Console/Development/Types/DevelopmentProcessEnvironmentOutcome";
import type { DevelopmentSupervisorTimings } from "#voltis/modules/Console/Development/Types/DevelopmentSupervisorTimings";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { DetachedServerStopper } from "#voltis/modules/Console/ServerControl/DetachedServerStopper";
import { ServerPidFile } from "#voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "#voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "#voltis/modules/Server/Instance/ServerStatusFile";
import { ProcessTerminator } from "#voltis/modules/Server/Instance/ProcessTerminator";
import { MAXIMUM_SHUTDOWN_TIMEOUT_MS } from "#voltis/modules/System/Config/ShutdownConfig";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { ScriptedSourceChangeWatcher } from "#voltis/modules/Testing/Internal/Console/ScriptedSourceChangeWatcher";
import { FakeDevelopmentProcessSpawner } from "#voltis/modules/Testing/Internal/Process/FakeDevelopmentProcessSpawner";
import type { FakeDevelopmentProcess } from "#voltis/modules/Testing/Internal/Process/FakeDevelopmentProcessSpawner";
import { ProcessTerminationListeners } from "#voltis/modules/Testing/Internal/Process/ProcessTerminationListeners";
import type { TerminationListenerSnapshot, TerminationSignalName } from "#voltis/modules/Testing/Internal/Process/ProcessTerminationListeners";
import { ScriptedProcessSignaller } from "#voltis/modules/Testing/Internal/Process/ScriptedProcessSignaller";
import { TimerRecorder } from "#voltis/modules/Testing/Internal/Timers/TimerRecorder";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";

/**
 * The rules `voltis dev`'s supervisor keeps, each pinned in
 * milliseconds through its seams: a fake spawner whose processes the
 * case ends, a scripted watcher the case reports changes through, a
 * scripted signaller for the locks' holders, and short timings. Each
 * timing is a distinct number, so a timer the supervisor arms can be
 * told apart by its delay.
 *
 * The rules a server depends on most: a restart sends one `SIGTERM`,
 * never a second, which would stop the server at once and abandon its
 * shutdown; the browser reloads only once the new server is listening;
 * and nothing the supervisor opened, a signal listener, the watch or a
 * timer, outlives its run. A run whose lock is lost stops, since the
 * files in `storage/framework` it works through went with it. Every
 * process it starts, a restarted server included, is given the
 * environment `dev` built as it started.
 */

const TIMINGS: DevelopmentSupervisorTimings = {
    changeSettlingWindowMs: 19,
    listeningPollIntervalMs: 5,
    listeningWaitMs: 1_009,
    viteStopWaitMs: 157,
    duplicateSignalWindowMs: 83,
    exitJudgementDelayMs: 23,
    lockCheckIntervalMs: 211,
    serverFallbackStopWaitMs: 151,
    serverStopAllowanceMs: 41,
    forcedKillWaitMs: 63,
};

const VITE_COMMAND_LINE = ["vite-binary", "--clearScreen", "false"];

/** The environment `dev` built, with the values it read from the env files left out. */
const BUILT_ENVIRONMENT: Readonly<Record<string, string>> = { PATH: "/usr/bin", HOME: "/home/dev" };

/** The line that says the env files could not be read, as far as its reason. */
const ENV_FILES_UNREAD_LINE = "The application's env files could not be read (";
const ORIGIN = "http://localhost:5173";

/** How long a case waits for something the supervisor does without being awaited. */
const EVENTUAL_WAIT_MS = 2_000;

async function eventually(condition: () => boolean, timeoutMs: number = EVENTUAL_WAIT_MS): Promise<void>
{
    const deadline = performance.now() + timeoutMs;

    while (condition() === false && performance.now() < deadline)
    {
        await Bun.sleep(2);
    }

    if (condition() === false)
    {
        throw new Error(`A condition the case waited for did not hold within ${timeoutMs} ms.`);
    }
}

/**
 * One supervisor's run, over a temporary application root, with every
 * seam faked and its output captured. By default each process it starts
 * exits on `SIGTERM` (with code 0) and on `SIGKILL`, as a well-behaved
 * process does; a case changes that per process through its `onSignal`.
 */
class SupervisorScenario
{
    public static readonly displayName: string = "SupervisorScenario";

    public readonly applicationRoot: string;
    public readonly captured: CapturedConsoleStreams = CapturedConsoleStreams.create();
    public readonly spawner: FakeDevelopmentProcessSpawner = new FakeDevelopmentProcessSpawner();
    public readonly watcher: ScriptedSourceChangeWatcher = new ScriptedSourceChangeWatcher();
    public readonly signaller: ScriptedProcessSignaller = new ScriptedProcessSignaller();
    public readonly pidFile: DevelopmentPidFile;
    public readonly serverPidFile: ServerPidFile;
    public readonly statusFile: ServerStatusFile;
    public readonly paths: AssetPaths;
    public readonly supervisor: DevelopmentSupervisor;
    public ownListeners: TerminationListenerSnapshot = ProcessTerminationListeners.none();
    public exitCode: number | null = null;

    private running: Promise<number> | null = null;

    /** Whether the run has ended, with an exit code or by failing. */
    private hasSettled: boolean = false;

    public constructor(options: {
        readonly withVite?: boolean;
        readonly timings?: Partial<DevelopmentSupervisorTimings>;
        readonly applicationRoot?: string;
        readonly processEnvironment?: DevelopmentProcessEnvironmentOutcome;
    } = {})
    {
        this.applicationRoot = options.applicationRoot ?? realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-dev-supervisor-")));
        this.pidFile = new DevelopmentPidFile(this.applicationRoot);
        this.serverPidFile = new ServerPidFile(this.applicationRoot);
        this.statusFile = new ServerStatusFile(this.applicationRoot);
        this.paths = new AssetPaths(this.applicationRoot);
        this.spawner.onSpawn = (spawnedProcess) =>
        {
            spawnedProcess.onSignal = (signalName) =>
            {
                if (signalName === "SIGTERM")
                {
                    spawnedProcess.exitWith(0);
                }
                else
                {
                    spawnedProcess.exitBySignal("SIGKILL");
                }
            };
        };
        this.supervisor = new DevelopmentSupervisor({
            basePath: this.applicationRoot,
            entryPath: joinPath(this.applicationRoot, "main.ts"),
            viteCommandLine: options.withVite === true ? VITE_COMMAND_LINE : null,
            io: new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, this.captured.streams),
            processEnvironment: options.processEnvironment ?? { outcome: "env-files-read", environment: BUILT_ENVIRONMENT },
            spawner: this.spawner,
            watcher: this.watcher,
            signaller: this.signaller,
            timings: { ...TIMINGS, ...options.timings },
        });
    }

    /** Starts the run, and records the signal listeners it bound, which it binds before its first wait. */
    public start(): this
    {
        const binding = ProcessTerminationListeners.boundBy(() => this.supervisor.run());

        this.ownListeners = binding.listeners;
        this.running = binding.result;
        this.running.then((exitCode) =>
        {
            this.exitCode = exitCode;
            this.hasSettled = true;
        }, () =>
        {
            this.hasSettled = true;
        });

        return this;
    }

    public async finished(): Promise<number>
    {
        if (this.running === null)
        {
            throw new Error("The scenario was never started.");
        }

        return await this.running;
    }

    /** The server processes started, in order. */
    public get servers(): readonly FakeDevelopmentProcess[]
    {
        return this.spawner.spawnedWith("serve");
    }

    public get vite(): FakeDevelopmentProcess
    {
        const viteProcess = this.spawner.spawnedWith("vite-binary")[0];

        if (viteProcess === undefined)
        {
            throw new Error("No Vite process was started.");
        }

        return viteProcess;
    }

    public server(index: number): FakeDevelopmentProcess
    {
        const serverProcess = this.servers[index];

        if (serverProcess === undefined)
        {
            throw new Error(`Server ${index} was never started.`);
        }

        return serverProcess;
    }

    /** What the supervisor wrote, both streams together. */
    public output(): string
    {
        return this.captured.stdout() + this.captured.stderr();
    }

    /** Has `serverProcess` write its status file, as a server does once it is listening, with Vite's hot file when Vite runs. */
    public listens(serverProcess: FakeDevelopmentProcess, overrides: Partial<ServerStatusSnapshot> = {}): void
    {
        this.statusFile.write(SupervisorScenario.snapshotFor(serverProcess.pid, overrides));
    }

    public writeHotFile(): void
    {
        mkdirSync(dirnamePath(this.paths.hotFile), { recursive: true });
        writeFileSync(this.paths.hotFile, ORIGIN, "utf-8");
    }

    public deliver(signalName: TerminationSignalName): void
    {
        ProcessTerminationListeners.deliver(signalName, this.ownListeners, "the dev supervisor");
    }

    public static snapshotFor(pid: number, overrides: Partial<ServerStatusSnapshot> = {}): ServerStatusSnapshot
    {
        const now = new Date().toISOString();

        return {
            pid: pid,
            startedAt: now,
            heartbeatAt: now,
            hostname: "127.0.0.1",
            port: 8080,
            url: "http://127.0.0.1:8080",
            appName: "Shop",
            environment: "development",
            requestsServed: 0,
            activeRequests: 0,
            resolvedShutdownTimeoutMs: 100,
            entry: "main.ts",
            logFiles: [],
            ...overrides,
        };
    }

    /** Ends a run a case left going: a signal, and every process it started ended. */
    public async endIfRunning(): Promise<void>
    {
        if (this.running === null || this.hasSettled)
        {
            return;
        }

        for (const spawnedProcess of this.spawner.spawned)
        {
            if (spawnedProcess.exited === false)
            {
                spawnedProcess.exitBySignal("SIGKILL");
            }
        }

        try
        {
            this.deliver("SIGTERM");
        }
        catch (deliveryError)
        {
            throw new Error(`A run the case left going could not be ended: ${String(deliveryError)}`);
        }

        await PromiseSettlement.settledWithin(this.running, 3_000);
    }
}

describe("DevelopmentSupervisor's rules", () =>
{
    let scenario: SupervisorScenario | null = null;
    let timers: TimerRecorder | null = null;
    let listenersBeforeCase: TerminationListenerSnapshot = ProcessTerminationListeners.none();

    beforeEach(() =>
    {
        listenersBeforeCase = ProcessTerminationListeners.current();
    });

    afterEach(async () =>
    {
        try
        {
            await scenario?.endIfRunning();
        }
        finally
        {
            timers?.restore();
            timers = null;
            ProcessTerminationListeners.removeBoundSince(listenersBeforeCase);

            if (scenario !== null)
            {
                rmSync(scenario.applicationRoot, { recursive: true, force: true });
            }

            scenario = null;
        }
    });

    function started(options?: ConstructorParameters<typeof SupervisorScenario>[0]): SupervisorScenario
    {
        scenario = new SupervisorScenario(options).start();

        return scenario;
    }

    /** A run whose first server is listening, and announced. */
    async function runningAndListening(options?: ConstructorParameters<typeof SupervisorScenario>[0]): Promise<SupervisorScenario>
    {
        const run = started(options);

        if (options?.withVite === true)
        {
            run.writeHotFile();
        }

        run.listens(run.server(0));
        await eventually(() => run.output().includes("The application is at"));

        return run;
    }

    describe("a restart", () =>
    {
        test("a change sends the server exactly one SIGTERM, and the new server is started only after the old one has exited", async () =>
        {
            const run = await runningAndListening();
            const firstServer = run.server(0);

            // The first server takes its time to shut down.
            firstServer.onSignal = null;
            run.watcher.reportChange("modules/Calendar/CalendarModule.ts");
            await eventually(() => firstServer.signalsReceived.length > 0);
            await Bun.sleep(30);

            expect(firstServer.signalsReceived).toEqual(["SIGTERM"]);
            expect(run.servers.length).toBe(1);

            firstServer.exitWith(0);
            await eventually(() => run.servers.length === 2);

            expect(run.server(1).argumentVector).toEqual([process.execPath, joinPath(run.applicationRoot, "main.ts"), "serve"]);
            expect(run.server(1).workingDirectory).toBe(run.applicationRoot);
            expect(run.output()).toContain("Changed: modules/Calendar/CalendarModule.ts.");
            expect(run.output()).toContain("Restarting the server...");
        });

        test("changes inside the settling window make one restart, naming the first three and counting the rest", async () =>
        {
            const run = await runningAndListening();

            for (const changedPath of ["modules/A.ts", "modules/B.ts", "modules/C.ts", "modules/D.ts", "modules/E.ts", "modules/A.ts"])
            {
                run.watcher.reportChange(changedPath);
            }

            await eventually(() => run.servers.length === 2);
            await Bun.sleep(60);

            expect(run.servers.length).toBe(2);
            expect(run.server(0).signalsReceived).toEqual(["SIGTERM"]);
            expect(run.output()).toContain("Changed: modules/A.ts, modules/B.ts, modules/C.ts and 2 more.");
        });

        test("changes that keep arriving, each inside the window of the last, make one restart once they stop", async () =>
        {
            const run = await runningAndListening();

            // Six changes ten milliseconds apart: together they last longer
            // than one window, but none comes a window after the last.
            for (let changeNumber = 0; changeNumber < 6; changeNumber += 1)
            {
                run.watcher.reportChange(`modules/Change${changeNumber}.ts`);
                await Bun.sleep(10);
            }

            await eventually(() => run.servers.length === 2);
            await Bun.sleep(80);

            expect(run.servers.length).toBe(2);
            expect(run.output().split("Changed:").length - 1).toBe(1);
        });

        test("a change the server does not need restarting for, such as browser code, restarts nothing", async () =>
        {
            const run = await runningAndListening();

            run.watcher.reportChange("modules/Calendar/resources/pages/Index.vue");
            run.watcher.reportChange("public/build/assets/main.js");
            await Bun.sleep(80);

            expect(run.servers.length).toBe(1);
            expect(run.output()).not.toContain("Changed:");
        });

        test("changes arriving during a restart make exactly one more, once that restart has started its server", async () =>
        {
            const run = await runningAndListening();
            const firstServer = run.server(0);

            firstServer.onSignal = null;
            run.watcher.reportChange("modules/A.ts");
            await eventually(() => firstServer.signalsReceived.length === 1);

            run.watcher.reportChange("modules/B.ts");
            await Bun.sleep(40);
            run.watcher.reportChange("modules/C.ts");
            await Bun.sleep(40);
            firstServer.exitWith(0);

            await eventually(() => run.servers.length === 3);
            await Bun.sleep(80);

            expect(run.servers.length).toBe(3);
            expect(run.server(1).signalsReceived).toEqual(["SIGTERM"]);
        });

        test("a server not yet listening is stopped for a queued restart with one SIGTERM, waited for the fallback time, and no second signal", async () =>
        {
            timers = TimerRecorder.install();

            const run = await runningAndListening();
            const firstServer = run.server(0);

            firstServer.onSignal = null;
            run.watcher.reportChange("modules/A.ts");
            await eventually(() => firstServer.signalsReceived.length === 1);
            run.watcher.reportChange("modules/B.ts");
            await Bun.sleep(40);

            // The second server never says it is listening, and takes a
            // moment to shut down when it is told to.
            run.spawner.onSpawn = (spawnedProcess) =>
            {
                spawnedProcess.onSignal = (signalName) =>
                {
                    setTimeout(() => spawnedProcess.exitWith(signalName === "SIGTERM" ? 0 : 137), 20);
                };
            };
            firstServer.exitWith(0);

            await eventually(() => run.servers.length === 3);

            expect(run.server(1).signalsReceived).toEqual(["SIGTERM"]);
            expect(timers.timersArmedFor(TIMINGS.serverFallbackStopWaitMs).length).toBeGreaterThan(0);
        });
    });

    describe("the processes' environment", () =>
    {
        test("the server and Vite are started with the environment dev built, and so is each restarted server", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.watcher.reportChange(".env");
            await eventually(() => run.servers.length === 2);

            expect(run.vite.environment).toEqual(BUILT_ENVIRONMENT);
            expect(run.server(0).environment).toEqual(BUILT_ENVIRONMENT);
            expect(run.server(1).environment).toEqual(BUILT_ENVIRONMENT);
        });

        test("env files that were read print nothing about them", async () =>
        {
            const run = await runningAndListening();

            expect(run.output()).not.toContain(ENV_FILES_UNREAD_LINE);
        });

        test("env files that could not be read print why, and that a change to .env applies once dev is started again", async () =>
        {
            const environmentAsItIs = { PATH: "/usr/bin", APP_NAME: "read as dev started" };
            const run = await runningAndListening({
                processEnvironment: { outcome: "env-files-unread", environment: environmentAsItIs, reason: "Bun exited with code 1" },
            });

            expect(run.output()).toContain(
                "The application's env files could not be read (Bun exited with code 1), so the server is started with " +
                "the values 'voltis dev' read from them as it started. A change to .env still restarts the server, but " +
                "the server keeps those values: start 'voltis dev' again to apply one."
            );
            expect(run.server(0).environment).toEqual(environmentAsItIs);
        });

        test("the reason the env files could not be read is printed with its control characters removed", async () =>
        {
            const run = await runningAndListening({
                processEnvironment: { outcome: "env-files-unread", environment: BUILT_ENVIRONMENT, reason: "Bun wrote the variable '\u001b[2JAPP' as something other than text" },
            });

            expect(run.output()).toContain("Bun wrote the variable '[2JAPP' as something other than text");
            expect(run.output()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
        });

        test("a run refused because another dev holds the lock says only that, even when the env files could not be read", async () =>
        {
            const run = new SupervisorScenario({
                processEnvironment: { outcome: "env-files-unread", environment: BUILT_ENVIRONMENT, reason: "Bun exited with code 1" },
            });

            scenario = run;
            run.pidFile.write(999_804);
            run.signaller.script(999_804, { liveness: "always-alive" });
            run.start();

            expect(await run.finished()).toBe(1);
            expect(run.output()).toContain("Another 'voltis dev' (pid 999804) already runs from this directory.");
            expect(run.output()).not.toContain(ENV_FILES_UNREAD_LINE);
        });
    });

    describe("the browser's reload", () =>
    {
        test("is written once the status file names the new server, after a restart with Vite, and the line says so", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2);
            await Bun.sleep(30);

            // The status file still names the first server: no reload yet.
            expect(existsSync(run.paths.reloadMarkerFile)).toBe(false);

            run.listens(run.server(1));
            await eventually(() => existsSync(run.paths.reloadMarkerFile));

            expect(readFileSync(run.paths.reloadMarkerFile, "utf-8")).toBe(`${run.server(1).pid}\n`);
            expect(run.output()).toMatch(/The server is listening again at http:\/\/127\.0\.0\.1:8080, \d+ ms after it was started\. The open pages are reloaded\./u);
        });

        test("is never written for the first start, which has no open pages to reload", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            await Bun.sleep(40);

            expect(existsSync(run.paths.reloadMarkerFile)).toBe(false);
            expect(run.output()).toContain(
                "The application is at http://127.0.0.1:8080. The address Vite prints is its own, for the front-end files: open the application's."
            );
        });

        test("is never written without Vite, whose plugin is what reloads the pages", async () =>
        {
            const run = await runningAndListening();

            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2);
            run.listens(run.server(1));
            await eventually(() => run.output().includes("The server is listening again"));

            expect(existsSync(run.paths.reloadMarkerFile)).toBe(false);
            expect(run.output()).not.toContain("The open pages are reloaded.");
        });

        test("waits for Vite's hot file as well as the server's status file", async () =>
        {
            const run = started({ withVite: true });

            run.listens(run.server(0));
            await Bun.sleep(40);

            expect(run.output()).not.toContain("The application is at");

            run.writeHotFile();
            await eventually(() => run.output().includes("The application is at"));
        });

        test("is not written for a server that exited, or was signalled, before its status file named it", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2);
            run.server(1).exitWith(1);
            await Bun.sleep(40);
            run.listens(run.server(1));
            await Bun.sleep(40);

            expect(existsSync(run.paths.reloadMarkerFile)).toBe(false);
        });

        test("a status file that cannot be read is reported once, and no reload is written", async () =>
        {
            const run = started({ withVite: true });

            run.writeHotFile();
            mkdirSync(run.statusFile.path, { recursive: true });
            await Bun.sleep(60);

            const reports = run.output().split("could not be read").length - 1;

            expect(reports).toBe(1);
            expect(run.output()).toContain("so 'voltis dev' cannot see the server become ready");
            rmSync(run.statusFile.path, { recursive: true, force: true });
        });

        test("a server not listening within the wait is left running, and the wait ends with a line", async () =>
        {
            const run = started({ timings: { listeningWaitMs: 30 } });

            await eventually(() => run.output().includes("were not both ready"));

            expect(run.server(0).signalsReceived).toEqual([]);
            expect(run.output()).toContain(`The server (pid ${run.server(0).pid}) and the front end were not both ready`);
        });
    });

    describe("a process that ends by itself", () =>
    {
        test("a server that exits is left stopped, and the next change starts it with no stop", async () =>
        {
            const run = await runningAndListening();

            run.server(0).exitWith(1);
            await eventually(() => run.output().includes("The server exited with code 1."));

            expect(run.output()).toContain("The server exited with code 1. It is started again at the next change.");
            expect(run.servers.length).toBe(1);

            run.watcher.reportChange("modules/Calendar/Domain/Event.ts");
            await eventually(() => run.servers.length === 2);

            expect(run.server(0).signalsReceived).toEqual([]);
            expect(run.output()).toContain("Starting the server...");
        });

        test("a server ended by a signal is named by it", async () =>
        {
            const run = await runningAndListening();

            run.server(0).exitBySignal("SIGSEGV");
            await eventually(() => run.output().includes("The server was ended by SIGSEGV."));
        });

        test("Vite exiting ends the run with exit code 1, stops the server, and suggests another port when it failed", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.vite.exitWith(1);

            expect(await run.finished()).toBe(1);
            expect(run.server(0).signalsReceived).toEqual(["SIGTERM"]);
            expect(run.output()).toContain("The Vite development server exited with code 1, so 'voltis dev' stops.");
            expect(run.output()).toContain("If it said its port is in use, start 'voltis dev' again with --vite-port=<another port>.");
        });

        test("Vite exiting with code 0 ends the run with no port suggestion", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.vite.exitWith(0);

            expect(await run.finished()).toBe(1);
            expect(run.output()).not.toContain("--vite-port");
        });

        test("an exit that arrives just before the supervisor hears the interrupt is not reported as by itself", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            // A terminal's Ctrl+C reached both processes first, and the
            // supervisor has heard them exit before its own SIGINT arrives,
            // inside the delay before it judges an exit.
            run.server(0).exitWith(130);
            run.vite.exitWith(130);
            await Bun.sleep(5);
            run.deliver("SIGINT");

            expect(await run.finished()).toBe(0);

            // Past the judgement delay the exits are judged, if they are
            // judged at all.
            await Bun.sleep(TIMINGS.exitJudgementDelayMs + 30);

            expect(run.output()).not.toContain("exited with code 130");
        });
    });

    describe("a fault in its own work", () =>
    {
        test("a fault in work nothing awaits is reported, and ends the run with exit code 1, stopping Vite, never leaving it running unsupervised", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.server(0).failExitWith(new Error("the exit could not be read"));

            expect(await run.finished()).toBe(1);
            expect(run.output()).toContain("'voltis dev' failed, and stops: ");
            expect(run.output()).toContain("the exit could not be read");
            expect(run.vite.signalsReceived).toEqual(["SIGTERM"]);
        });
    });

    describe("the server's stop wait", () =>
    {
        test("is the shutdown time the status file records, plus the allowance, when the file names the server", async () =>
        {
            timers = TimerRecorder.install();

            const run = started();

            run.listens(run.server(0), { resolvedShutdownTimeoutMs: 300 });
            await eventually(() => run.output().includes("The application is at"));
            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2);

            expect(timers.timersArmedFor(300 + TIMINGS.serverStopAllowanceMs).length).toBe(1);
        });

        test("is the fallback when the status file does not name the server", async () =>
        {
            timers = TimerRecorder.install();

            const run = await runningAndListening();

            run.statusFile.write(SupervisorScenario.snapshotFor(999_901));
            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2);

            expect(timers.timersArmedFor(TIMINGS.serverFallbackStopWaitMs).length).toBe(1);
        });

        test("is capped at the largest wait a timer can hold, for the largest shutdown time a server can record", async () =>
        {
            timers = TimerRecorder.install();

            const run = started();

            run.listens(run.server(0), { resolvedShutdownTimeoutMs: MAXIMUM_SHUTDOWN_TIMEOUT_MS });
            await eventually(() => run.output().includes("The application is at"));
            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2);

            expect(timers.timersArmedFor(PromiseSettlement.MAX_WINDOW_MS).length).toBe(1);
        });

        test("a status file holding a wait past the largest a server can record is refused, and the fallback used", async () =>
        {
            timers = TimerRecorder.install();

            const run = await runningAndListening();

            writeFileSync(run.statusFile.path, JSON.stringify(SupervisorScenario.snapshotFor(run.server(0).pid, { resolvedShutdownTimeoutMs: 1e21 })), "utf-8");
            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2);

            expect(timers.timersArmedFor(TIMINGS.serverFallbackStopWaitMs).length).toBe(1);
            expect(timers.timersArmedFor(1e21 + TIMINGS.serverStopAllowanceMs)).toEqual([]);
        });
    });

    describe("a process that will not stop", () =>
    {
        test("a server still running after its wait is killed, and the restart goes on", async () =>
        {
            const run = await runningAndListening();
            const firstServer = run.server(0);

            firstServer.onSignal = (signalName) =>
            {
                if (signalName === "SIGKILL")
                {
                    firstServer.exitBySignal("SIGKILL");
                }
            };
            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2, 3_000);

            expect(firstServer.signalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
            expect(run.output()).toContain(`The server (pid ${firstServer.pid}) did not stop within 141 ms, so it is killed.`);
        });

        test("a server that survives even SIGKILL ends the run with exit code 1", async () =>
        {
            const run = await runningAndListening();
            const firstServer = run.server(0);

            firstServer.onSignal = null;
            run.watcher.reportChange("modules/A.ts");

            expect(await run.finished()).toBe(1);
            expect(firstServer.signalsReceived).toEqual(["SIGTERM", "SIGKILL"]);
            expect(run.output()).toContain(
                `The server (pid ${firstServer.pid}) did not exit even after SIGKILL. Stop it by hand before 'voltis dev' is started again.`
            );
            firstServer.exitBySignal("SIGKILL");
        });
    });

    describe("signals", () =>
    {
        test("SIGINT sends nothing, since the terminal's Ctrl+C reached the processes too, and the run ends 0 once they exit", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.deliver("SIGINT");
            await Bun.sleep(30);

            expect(run.server(0).signalsReceived).toEqual([]);
            expect(run.vite.signalsReceived).toEqual([]);
            expect(run.output()).toContain("Received SIGINT: stopping once the server has shut down.");

            run.server(0).exitWith(130);
            run.vite.exitWith(130);

            expect(await run.finished()).toBe(0);
        });

        test("after SIGINT, a process still running once its wait is over is sent SIGTERM then, with a line saying why", async () =>
        {
            const run = await runningAndListening();

            run.deliver("SIGINT");

            expect(await run.finished()).toBe(0);
            expect(run.server(0).signalsReceived).toEqual(["SIGTERM"]);
            expect(run.output()).toContain(
                `The server (pid ${run.server(0).pid}) is still running 141 ms after the interrupt, which it may never have received, so it is sent SIGTERM.`
            );
        });

        test.each(["SIGTERM", "SIGHUP"] as const)("%s sends each running process one SIGTERM, and the run ends 0", async (signalName) =>
        {
            const run = await runningAndListening({ withVite: true });

            run.deliver(signalName);

            expect(await run.finished()).toBe(0);
            expect(run.server(0).signalsReceived).toEqual(["SIGTERM"]);
            expect(run.vite.signalsReceived).toEqual(["SIGTERM"]);
        });

        test("a copy of a signal inside the window is ignored, whatever its name", async () =>
        {
            const run = await runningAndListening();

            run.server(0).onSignal = null;
            run.deliver("SIGTERM");
            run.deliver("SIGTERM");
            run.deliver("SIGHUP");
            await Bun.sleep(30);

            expect(run.server(0).signalsReceived).toEqual(["SIGTERM"]);
            expect(run.output()).not.toContain("again");

            run.server(0).exitWith(0);
            await run.finished();
        });

        test("a later SIGTERM is passed on as each process's second, and a later SIGINT is not", async () =>
        {
            const run = await runningAndListening();

            // A shutdown long enough that the server is still being waited
            // for when the later signals arrive.
            run.listens(run.server(0), { resolvedShutdownTimeoutMs: 5_000 });
            run.server(0).onSignal = null;
            run.deliver("SIGTERM");
            await Bun.sleep(TIMINGS.duplicateSignalWindowMs + 20);
            run.deliver("SIGINT");

            expect(run.server(0).signalsReceived).toEqual(["SIGTERM"]);

            // The later SIGINT opened a window of its own, which a copy of
            // it would fall inside.
            await Bun.sleep(TIMINGS.duplicateSignalWindowMs + 20);
            run.deliver("SIGTERM");

            expect(run.server(0).signalsReceived).toEqual(["SIGTERM", "SIGTERM"]);
            expect(run.output()).toContain("Received SIGTERM again, so each process still running is told to stop at once.");

            run.server(0).exitWith(143);
            await run.finished();
        });
    });

    describe("the lock", () =>
    {
        test("is refused while another dev holds it, with nothing started, watched or bound", async () =>
        {
            const run = new SupervisorScenario();

            scenario = run;
            run.pidFile.write(999_801);
            run.signaller.script(999_801, { liveness: "always-alive" });
            run.start();

            expect(await run.finished()).toBe(1);
            expect(run.spawner.spawned).toEqual([]);
            expect(run.watcher.isWatching).toBe(false);
            expect(run.ownListeners).toEqual(ProcessTerminationListeners.none());
            expect(run.pidFile.read()).toBe(999_801);
            expect(run.output()).toContain("Another 'voltis dev' (pid 999801) already runs from this directory.");
        });

        test("is taken over, with a warning, when the process holding it is gone", async () =>
        {
            const run = new SupervisorScenario();

            scenario = run;
            run.pidFile.write(999_802);
            run.start();

            expect(run.pidFile.read()).toBe(process.pid);
            expect(run.output()).toContain(`The lock at '${run.pidFile.path}' named pid 999802, which is no longer running`);
            expect(run.servers.length).toBe(1);
        });

        test("is refused while the server's own lock names a live process", async () =>
        {
            const run = new SupervisorScenario();

            scenario = run;
            run.serverPidFile.write(999_803);
            run.signaller.script(999_803, { liveness: "always-alive" });
            run.start();

            expect(await run.finished()).toBe(1);
            expect(run.spawner.spawned).toEqual([]);
            expect(run.output()).toContain("A server (pid 999803) already runs from this directory, and 'voltis dev' starts its own.");
        });

        test("is removed at the end with the hot file and the reload marker, when it still names this process", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.deliver("SIGTERM");
            await run.finished();

            expect(existsSync(run.pidFile.path)).toBe(false);
            expect(existsSync(run.paths.hotFile)).toBe(false);
        });

        test("is left, with the hot file, when another dev has taken it over meanwhile", async () =>
        {
            const run = await runningAndListening({ withVite: true });

            run.pidFile.write(999_804);
            run.deliver("SIGTERM");
            await run.finished();

            expect(run.pidFile.read()).toBe(999_804);
            expect(existsSync(run.paths.hotFile)).toBe(true);
        });
    });

    describe("a lost lock", () =>
    {
        /** What the error says after its first sentence, whatever was lost. */
        const WHY_AND_WHAT_TO_DO =
            " The folder storage/framework holds the files this run works through: its lock, the server's process id " +
            "and status, and the address pages load the front end from. 'voltis dev' cannot carry on without them, " +
            "so it stops, and stops the server and Vite with it. Start 'voltis dev' again, which writes the files " +
            "afresh. While it runs, leave storage/framework as it is: stop 'voltis dev' first to clear anything there.";

        /** A run with Vite whose server is listening, checking its lock every few milliseconds. */
        async function runningWithFrequentLockChecks(): Promise<SupervisorScenario>
        {
            return await runningAndListening({ withVite: true, timings: { lockCheckIntervalMs: 7 } });
        }

        test("storage/framework removed while dev runs ends it with exit code 1, the server and Vite each sent one SIGTERM, and a line saying what happened and what to do", async () =>
        {
            timers = TimerRecorder.install();

            const run = await runningWithFrequentLockChecks();
            const frameworkFolder = dirnamePath(run.pidFile.path);

            rmSync(frameworkFolder, { recursive: true, force: true });

            expect(await run.finished()).toBe(1);
            expect(run.captured.stderr()).toContain(`The folder '${frameworkFolder}' was removed while 'voltis dev' was running.${WHY_AND_WHAT_TO_DO}`);
            expect(run.server(0).signalsReceived).toEqual(["SIGTERM"]);
            expect(run.vite.signalsReceived).toEqual(["SIGTERM"]);
            expect(run.servers.length).toBe(1);

            // Each was signalled as the run began to stop, not after a wait for an interrupt that never came.
            expect(run.output()).not.toContain("is still running");

            // The run's own release writes nothing back into the folder that went.
            expect(existsSync(frameworkFolder)).toBe(false);
            expect(ProcessTerminationListeners.current()).toEqual(listenersBeforeCase);
            expect(run.watcher.closeCount).toBeGreaterThan(0);

            await Bun.sleep(30);

            expect(timers.timersArmedFor(7).every((timer) => timer.hasFired() || timer.isCleared())).toBe(true);
        });

        test("the folder's files removed and the folder left ends it the same way, naming the lock", async () =>
        {
            const run = await runningWithFrequentLockChecks();

            rmSync(run.pidFile.path);
            rmSync(run.paths.hotFile);
            rmSync(run.statusFile.path);

            expect(await run.finished()).toBe(1);
            expect(run.captured.stderr()).toContain(
                `The lock of this 'voltis dev' at '${run.pidFile.path}' was removed while 'voltis dev' was running.${WHY_AND_WHAT_TO_DO}`
            );
            expect(run.server(0).signalsReceived).toEqual(["SIGTERM"]);
            expect(run.vite.signalsReceived).toEqual(["SIGTERM"]);
        });

        test("a lock another process wrote ends it, naming both pids, and leaves that lock and the hot file where they are", async () =>
        {
            const run = await runningWithFrequentLockChecks();

            run.pidFile.write(999_807);

            expect(await run.finished()).toBe(1);
            expect(run.captured.stderr()).toContain(
                `The lock of this 'voltis dev' (pid ${process.pid}) at '${run.pidFile.path}' now names pid 999807, ` +
                `so it was written again while 'voltis dev' was running.${WHY_AND_WHAT_TO_DO}`
            );
            expect(run.pidFile.read()).toBe(999_807);
            expect(existsSync(run.paths.hotFile)).toBe(true);
        });

        test("a lock that can no longer be read ends it, with the reason", async () =>
        {
            const run = await runningWithFrequentLockChecks();

            // A folder where the lock's file was: reading it fails with something other than absence.
            rmSync(run.pidFile.path);
            mkdirSync(run.pidFile.path);

            expect(await run.finished()).toBe(1);
            expect(run.captured.stderr()).toMatch(/The lock of this 'voltis dev' at '[^']+dev\.pid' can no longer be read \(EISDIR[^)]*\)\. The folder storage\/framework holds/u);

            // The run's release cannot read it either: it says so, and leaves the files beside it.
            expect(run.output()).toMatch(/The lock at '[^']+dev\.pid' could not be read as 'voltis dev' ended \(EISDIR[^)]*\), so the files beside it are left where they are\./u);
            expect(existsSync(run.paths.hotFile)).toBe(true);
        });

        test("while the lock still names this dev it is checked again and again, and nothing is stopped or said", async () =>
        {
            timers = TimerRecorder.install();

            const run = await runningWithFrequentLockChecks();

            await eventually(() => (timers?.timersArmedFor(7).length ?? 0) >= 5);

            expect(run.exitCode).toBeNull();
            expect(run.server(0).signalsReceived).toEqual([]);
            expect(run.vite.signalsReceived).toEqual([]);
            expect(run.captured.stderr()).toBe("");
            expect(timers.timersArmedFor(7).every((timer) => timer.handle.hasRef() === false)).toBe(true);
        });

        test("the lock is not checked once dev is stopping, so removing it then changes nothing", async () =>
        {
            const run = await runningWithFrequentLockChecks();

            // The server takes a while to stop, and the lock goes in that while.
            run.server(0).onSignal = () => undefined;
            run.deliver("SIGTERM");
            rmSync(dirnamePath(run.pidFile.path), { recursive: true, force: true });
            await Bun.sleep(40);
            run.server(0).exitWith(0);

            expect(await run.finished()).toBe(0);
            expect(run.output()).not.toContain("was removed while 'voltis dev' was running");
        });

        test("the folder's path and the read failure are printed with their control characters removed", async () =>
        {
            const hostileRoot = joinPath(realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-dev-supervisor-"))), "shop\u001b[2J");

            mkdirSync(hostileRoot, { recursive: true });

            const removedFolderRun = new SupervisorScenario({ applicationRoot: hostileRoot, timings: { lockCheckIntervalMs: 7 } });

            scenario = removedFolderRun;
            removedFolderRun.start();
            rmSync(dirnamePath(removedFolderRun.pidFile.path), { recursive: true, force: true });

            expect(await removedFolderRun.finished()).toBe(1);
            expect(removedFolderRun.captured.stderr()).toContain("shop[2J/storage/framework' was removed while 'voltis dev' was running.");

            // A run with no Vite names the server alone as what it stops.
            expect(removedFolderRun.captured.stderr()).toContain("so it stops, and stops the server with it. Start 'voltis dev' again");
            expect(removedFolderRun.output()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);

            const unreadableLockRun = new SupervisorScenario({ applicationRoot: hostileRoot, timings: { lockCheckIntervalMs: 7 } });

            scenario = unreadableLockRun;
            unreadableLockRun.start();
            rmSync(unreadableLockRun.pidFile.path);
            mkdirSync(unreadableLockRun.pidFile.path);

            expect(await unreadableLockRun.finished()).toBe(1);
            expect(unreadableLockRun.captured.stderr()).toContain("shop[2J/storage/framework/dev.pid' can no longer be read (EISDIR");
            expect(unreadableLockRun.output()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
            rmSync(dirnamePath(hostileRoot), { recursive: true, force: true });
        });
    });

    describe("the files a server leaves", () =>
    {
        test("a server's lock and status file are removed when the server that left them exits", async () =>
        {
            const run = await runningAndListening();

            run.serverPidFile.write(run.server(0).pid);
            run.server(0).exitBySignal("SIGKILL");
            await eventually(() => existsSync(run.serverPidFile.path) === false);

            expect(existsSync(run.statusFile.path)).toBe(false);
        });

        test("they are left when they name another process", async () =>
        {
            const run = await runningAndListening();

            run.serverPidFile.write(999_805);
            run.server(0).exitBySignal("SIGKILL");
            await eventually(() => run.output().includes("was ended by SIGKILL"));

            expect(run.serverPidFile.read()).toBe(999_805);
            expect(existsSync(run.statusFile.path)).toBe(true);
        });

        test("a hot file a killed Vite left is removed as the run starts", () =>
        {
            const root = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-dev-supervisor-")));
            const leftHotFile = new AssetPaths(root).hotFile;

            mkdirSync(dirnamePath(leftHotFile), { recursive: true });
            writeFileSync(leftHotFile, ORIGIN, "utf-8");
            started({ applicationRoot: root });

            expect(existsSync(leftHotFile)).toBe(false);
        });
    });

    describe("nothing outlives the run", () =>
    {
        /** After the run: the listeners it bound gone, the watch closed, and every timer fired or cleared, none holding the process meanwhile. */
        async function expectEverythingReleased(run: SupervisorScenario, recorder: TimerRecorder): Promise<void>
        {
            expect(ProcessTerminationListeners.current()).toEqual(listenersBeforeCase);
            expect(run.watcher.closeCount).toBeGreaterThan(0);

            for (const timer of recorder.timersArmed())
            {
                expect(timer.hasFired() || timer.isCleared() || timer.handle.hasRef() === false).toBe(true);
            }

            await Bun.sleep(60);

            for (const timer of recorder.timersArmed())
            {
                expect(timer.hasFired() || timer.isCleared()).toBe(true);
            }
        }

        test("after a signal, with restarts and a reload behind it", async () =>
        {
            timers = TimerRecorder.install();

            const run = await runningAndListening({ withVite: true });

            run.watcher.reportChange("modules/A.ts");
            await eventually(() => run.servers.length === 2);
            run.listens(run.server(1));
            await eventually(() => existsSync(run.paths.reloadMarkerFile));
            run.watcher.reportChange("modules/B.ts");
            run.deliver("SIGTERM");
            await run.finished();

            await expectEverythingReleased(run, timers);
            expect(existsSync(run.paths.reloadMarkerFile)).toBe(false);
        });

        test("after Vite ends the run", async () =>
        {
            timers = TimerRecorder.install();

            const run = await runningAndListening({ withVite: true });

            run.vite.exitWith(1);
            await run.finished();

            await expectEverythingReleased(run, timers);
        });

        test("after the application's root can no longer be watched, which ends the run with exit code 1", async () =>
        {
            timers = TimerRecorder.install();

            const run = await runningAndListening();

            run.watcher.reportFailure(".", new Error("watch failed"));

            expect(await run.finished()).toBe(1);
            expect(run.output()).toContain("The application's root could not be watched (watch failed), so a change can no longer restart the server");
            await expectEverythingReleased(run, timers);
        });

        test("a wait still pending when the run ends does not hold the process", async () =>
        {
            timers = TimerRecorder.install();

            // The server never says it is listening, so the supervisor is
            // between two looks for it when it is told to stop.
            const run = started({ timings: { listeningPollIntervalMs: 401 } });

            await eventually(() => timers?.timersArmedFor(401).length === 1);
            run.deliver("SIGTERM");
            await run.finished();

            const pendingWaits = timers.timersArmedFor(401).filter((timer) => timer.hasFired() === false && timer.isCleared() === false);

            expect(pendingWaits.length).toBe(1);
            expect(pendingWaits.every((timer) => timer.handle.hasRef() === false)).toBe(true);
        });

        test("after a run that fails as it starts, its check of the lock is cleared with its listeners and its lock", async () =>
        {
            timers = TimerRecorder.install();

            const run = new SupervisorScenario();

            scenario = run;
            run.watcher.watch = () =>
            {
                throw new Error("the watch was refused");
            };
            run.start();

            const failure = await run.finished().then(() => null, (thrown: unknown) => thrown);

            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).message).toBe("the watch was refused");

            const lockChecks = timers.timersArmedFor(TIMINGS.lockCheckIntervalMs);

            expect(lockChecks.length).toBe(1);
            expect(lockChecks.every((timer) => timer.isCleared())).toBe(true);
            expect(ProcessTerminationListeners.current()).toEqual(listenersBeforeCase);
            expect(existsSync(run.pidFile.path)).toBe(false);
        });

        test("a run cannot be started twice", async () =>
        {
            const run = await runningAndListening();

            await expect(run.supervisor.run()).rejects.toThrow("A development supervisor runs once.");
        });
    });

    describe("what cannot be started", () =>
    {
        test("a folder that can no longer be watched is reported, and the run goes on", async () =>
        {
            const run = await runningAndListening();

            run.watcher.reportFailure("modules", new Error("too many files"));
            run.watcher.reportChange("shared/Domain/Entity.ts");
            await eventually(() => run.servers.length === 2);

            expect(run.output()).toContain("The folder 'modules' could not be watched (too many files), so a change in it does not restart the server.");
        });

        test("a Vite that cannot be started ends the run with exit code 1", async () =>
        {
            const run = new SupervisorScenario({ withVite: true });

            scenario = run;
            run.spawner.failNextSpawn(new Error("ENOENT: vite-binary"));
            run.start();

            expect(await run.finished()).toBe(1);
            expect(run.output()).toContain("The Vite development server could not be started (ENOENT: vite-binary), so 'voltis dev' stops.");
            expect(run.servers).toEqual([]);
        });

        test("a server that cannot be started is reported, and the next change starts it", async () =>
        {
            const run = new SupervisorScenario();

            scenario = run;
            run.spawner.failNextSpawn(new Error("EACCES: main.ts"));
            run.start();

            expect(run.output()).toContain("The server could not be started (EACCES: main.ts). It is started again at the next change.");

            run.watcher.reportChange("main.ts");
            await eventually(() => run.servers.length === 1);
        });
    });

    describe("what it prints", () =>
    {
        test.each([
            ["every address", "http://0.0.0.0:8080", "http://127.0.0.1:8080/"],
            ["every IPv6 address", "http://[::]:8080", "http://127.0.0.1:8080/"],
            ["a named host", "http://shop.test:8080", "http://shop.test:8080"],
        ])("a server listening on %s is shown at the address a browser opens", async (_label, recordedUrl, shownUrl) =>
        {
            const run = started();

            run.listens(run.server(0), { url: recordedUrl });
            await eventually(() => run.output().includes("The application is at"));

            expect(run.output()).toContain(`The application is at ${shownUrl}.`);
        });

        test("text from outside the process is printed with its control characters removed", async () =>
        {
            const run = started();

            run.listens(run.server(0), { url: "http://127.0.0.1:8080/\u001b[2J" });
            await eventually(() => run.output().includes("The application is at"));
            run.watcher.reportChange("modules/\u001b]0;owned\u0007Event.ts");
            await eventually(() => run.output().includes("Changed:"));
            run.watcher.reportFailure("shared/\u001b[31m", new Error("failed \u001b[2J"));

            expect(run.output()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
            expect(run.output()).toContain("Changed: modules/]0;ownedEvent.ts.");
        });

        test("the lock's path and the status file's path are printed with their control characters removed", async () =>
        {
            const hostileRoot = joinPath(realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-dev-supervisor-"))), "shop\u001b[2J");

            mkdirSync(hostileRoot, { recursive: true });

            const run = new SupervisorScenario({ applicationRoot: hostileRoot, withVite: true });

            scenario = run;
            run.pidFile.write(999_806);
            mkdirSync(run.statusFile.path, { recursive: true });
            run.writeHotFile();
            run.start();
            await eventually(() => run.output().includes("could not be read"));

            expect(run.output()).toContain("shop[2J");
            expect(run.output()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
            rmSync(run.statusFile.path, { recursive: true, force: true });
            rmSync(dirnamePath(hostileRoot), { recursive: true, force: true });
        });

        test("a failure's message is printed with its control characters removed", () =>
        {
            const run = new SupervisorScenario();

            scenario = run;
            run.spawner.failNextSpawn(new Error("spawn failed \u001b[2J\u009b"));
            run.start();

            expect(run.output()).toContain("The server could not be started (spawn failed [2J).");
            expect(run.output()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
        });
    });
});

/**
 * `voltis dev`'s supervisor takes shorter windows and waits from a test,
 * so its rules can be checked without real time passing. `dev` itself
 * gives none, so what it runs with is the defaults pinned here: a
 * test's short timings can never hide a default that changed.
 */
describe("DevelopmentSupervisor's default timings", () =>
{
    test("each default is the value dev has always run with, and the server's stop waits are server:stop's own", () =>
    {
        expect(DevelopmentSupervisor.DEFAULT_TIMINGS).toEqual({
            changeSettlingWindowMs: 100,
            listeningPollIntervalMs: 50,
            listeningWaitMs: 60_000,
            viteStopWaitMs: 5_000,
            duplicateSignalWindowMs: 500,
            exitJudgementDelayMs: 100,
            lockCheckIntervalMs: 1_000,
            serverFallbackStopWaitMs: DetachedServerStopper.FALLBACK_WAIT_MS,
            serverStopAllowanceMs: DetachedServerStopper.SHUTDOWN_BUDGET_BUFFER_MS,
            forcedKillWaitMs: ProcessTerminator.FORCED_KILL_WAIT_MS,
        });
        expect(Object.isFrozen(DevelopmentSupervisor.DEFAULT_TIMINGS)).toBe(true);
    });
});
