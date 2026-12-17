import { existsSync, rmSync } from "node:fs";
import { dirname as dirnamePath } from "node:path";

import { DevelopmentPidFile } from "#voltis/modules/Console/Development/DevelopmentPidFile";
import { DevelopmentProcessSpawner } from "#voltis/modules/Console/Development/DevelopmentProcessSpawner";
import { SourceChangeWatcher } from "#voltis/modules/Console/Development/SourceChangeWatcher";
import type { DevelopmentEnding } from "#voltis/modules/Console/Development/Types/DevelopmentEnding";
import type { DevelopmentProcessExit } from "#voltis/modules/Console/Development/Types/DevelopmentProcessExit";
import type { DevelopmentProcessStartOutcome } from "#voltis/modules/Console/Development/Types/DevelopmentProcessStartOutcome";
import type { DevelopmentSupervisorOptions } from "#voltis/modules/Console/Development/Types/DevelopmentSupervisorOptions";
import type { DevelopmentSupervisorTimings } from "#voltis/modules/Console/Development/Types/DevelopmentSupervisorTimings";
import type { SourceWatch } from "#voltis/modules/Console/Development/Types/SourceWatch";
import type { SpawnedDevelopmentProcess } from "#voltis/modules/Console/Development/Types/SpawnedDevelopmentProcess";
import type { SupervisedDevelopmentProcess } from "#voltis/modules/Console/Development/Types/SupervisedDevelopmentProcess";
import { WatchedSourcePaths } from "#voltis/modules/Console/Development/WatchedSourcePaths";
import type { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { DetachedServerStopper } from "#voltis/modules/Console/ServerControl/DetachedServerStopper";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";
import { ProcessTerminator } from "#voltis/modules/Server/Instance/ProcessTerminator";
import { ServerPidFile } from "#voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "#voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "#voltis/modules/Server/Instance/ServerStatusFile";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";
import { BrowserReloadMarker } from "#voltis/modules/View/Assets/BrowserReloadMarker";
import { ReachableServerUrl } from "#voltis/modules/Console/ServerControl/ReachableServerUrl";

/**
 * What `voltis dev` runs: the application's server, started again each
 * time its source changes, and, for an application with a front end,
 * the Vite development server beside it. It runs without booting the
 * application, so it reads no config and reports through the terminal
 * alone; the server it starts boots the application itself.
 *
 * - **Two processes, one terminal.** The server is started as
 *   `<entry> serve` and Vite from its own script. Both write to the
 *   terminal directly, and neither reads it.
 * - **A change restarts the server.** The source is watched as
 *   {@link WatchedSourcePaths} describes. Changes are gathered until
 *   none has arrived for {@link CHANGE_SETTLING_WINDOW_MS}, then the
 *   server is sent one `SIGTERM`, which runs its whole shutdown, waited
 *   for as long as it said its shutdown may take, killed if it is still
 *   there, and started again. A change that arrives while a restart is
 *   running causes one more restart once that one has started the
 *   server.
 * - **Each server reads the env files afresh.** Both processes are
 *   started with the environment `dev` built as it started: its own,
 *   less the values Bun read into it from the application's env files
 *   (`DevelopmentProcessEnvironment`). So a server started after a change
 *   to `.env` reads the file as it is then, and a variable set in the
 *   shell keeps its value. When the files could not be read, the
 *   environment is `dev`'s whole one, and a line says that a change to
 *   `.env` then applies only once `dev` is started again.
 * - **The server is never sent `SIGTERM` twice by a restart.** It takes
 *   a second signal as an order to stop at once, abandoning its
 *   shutdown, so a server already asked to stop is only waited for.
 * - **The browser reloads once the server is back.** When the started
 *   server's status file names it, which the server writes once it is
 *   listening, the reload marker is written, and the Vite plugin
 *   reloads the open pages. Reloading at the change itself would reload
 *   into a server that is not there.
 * - **A server that ends by itself is left stopped** until the next
 *   change, with a line saying so: a syntax error ends the server as it
 *   boots, and the fix is the change that starts it again.
 * - **Vite ending ends `dev`,** as a Vite that cannot start does: the
 *   pages would point at a development server that is gone.
 * - **Stopping.** A terminal's `Ctrl+C` reaches the server and Vite as
 *   it reaches this process, so they are waited for and sent nothing; a
 *   process still running once its wait is over may never have received
 *   the interrupt, and is sent `SIGTERM` then. A `SIGTERM` or `SIGHUP`
 *   may have reached this process alone, so each running process is
 *   sent one `SIGTERM`. Either way a process that outlives its wait is
 *   killed. Any signal arriving inside
 *   {@link DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS} of the last one acted on
 *   is taken for a copy of it and ignored, and a later `SIGTERM` or
 *   `SIGHUP` is passed on to the processes still running, as their own
 *   second signal.
 *
 * One `dev` runs per application directory: it holds the lock at
 * `storage/framework/dev.pid`, and refuses to start while another holds
 * it or while a server started some other way runs from the directory.
 *
 * A run that loses its lock stops. The lock is checked every
 * {@link LOCK_CHECK_INTERVAL_MS}, and a lock that is gone, or names
 * another process, means the files in `storage/framework` this run
 * works through were removed or replaced while it ran. The server and
 * Vite are stopped as any other ending stops them, with a line saying
 * what was lost and how to start again.
 */
export class DevelopmentSupervisor
{
    public static readonly displayName: string = "DevelopmentSupervisor";

    /**
     * How long the supervisor waits after a change, for another one,
     * before it restarts the server. One save is reported as several
     * changes, and a tool that rewrites many files reports them over a
     * moment, so the server restarts once for all of them.
     */
    private static readonly CHANGE_SETTLING_WINDOW_MS: number = 100;

    /** How often the supervisor looks for the started server's status file. */
    private static readonly LISTENING_POLL_INTERVAL_MS: number = 50;

    /**
     * How long a started server may take to be listening before the
     * supervisor stops waiting to say so and to reload the browser. The
     * server is left running: only the wait ends.
     */
    private static readonly LISTENING_WAIT_MS: number = 60_000;

    /** How long Vite may take to exit once it has been signalled. It has no requests to finish. */
    private static readonly VITE_STOP_WAIT_MS: number = 5_000;

    /**
     * Any signal arriving inside this window of the last one acted on
     * counts as a copy of it: one press of `Ctrl+C` in a terminal, or
     * one `kill` of a process group, can deliver a signal more than
     * once.
     */
    private static readonly DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS: number = 500;

    /**
     * How long the supervisor waits before it judges that a process
     * ended by itself. A terminal's `Ctrl+C` reaches the server and Vite
     * as it reaches this process, and either can have exited before this
     * process has handled its own copy of the signal.
     */
    private static readonly EXIT_JUDGEMENT_DELAY_MS: number = 100;

    /**
     * How long the supervisor waits between two checks that its lock
     * still names it. The lock's file is read, not watched: a watch on
     * `storage/framework` ends without an event when the folder itself
     * is removed, and a watch on `storage` reports nothing when the
     * folder's files are removed and the folder is left.
     */
    private static readonly LOCK_CHECK_INTERVAL_MS: number = 1_000;

    /** How many changed paths a restart's line names before it counts the rest. */
    private static readonly MAXIMUM_NAMED_CHANGES: number = 3;

    /**
     * The windows and waits `dev` runs with. The last three are the ones
     * `server:stop` keeps, so a server is given the same time to stop
     * whichever command stops it.
     */
    public static readonly DEFAULT_TIMINGS: DevelopmentSupervisorTimings = Object.freeze({
        changeSettlingWindowMs: DevelopmentSupervisor.CHANGE_SETTLING_WINDOW_MS,
        listeningPollIntervalMs: DevelopmentSupervisor.LISTENING_POLL_INTERVAL_MS,
        listeningWaitMs: DevelopmentSupervisor.LISTENING_WAIT_MS,
        viteStopWaitMs: DevelopmentSupervisor.VITE_STOP_WAIT_MS,
        duplicateSignalWindowMs: DevelopmentSupervisor.DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS,
        exitJudgementDelayMs: DevelopmentSupervisor.EXIT_JUDGEMENT_DELAY_MS,
        lockCheckIntervalMs: DevelopmentSupervisor.LOCK_CHECK_INTERVAL_MS,
        serverFallbackStopWaitMs: DetachedServerStopper.FALLBACK_WAIT_MS,
        serverStopAllowanceMs: DetachedServerStopper.SHUTDOWN_BUDGET_BUFFER_MS,
        forcedKillWaitMs: ProcessTerminator.FORCED_KILL_WAIT_MS,
    });

    private readonly io: ConsoleIo;
    private readonly spawner: DevelopmentProcessSpawner;
    private readonly watcher: SourceChangeWatcher;
    private readonly signaller: ProcessSignaller;
    private readonly pidFile: DevelopmentPidFile;
    private readonly serverPidFile: ServerPidFile;
    private readonly serverStatusFile: ServerStatusFile;
    private readonly reloadMarker: BrowserReloadMarker;
    private readonly timings: DevelopmentSupervisorTimings;

    /** The file Vite's plugin writes its address to once Vite is listening. */
    private readonly hotFilePath: string;

    /** Settles with the exit code, once every process the supervisor started has gone. */
    private readonly finished: PromiseWithResolvers<number> = Promise.withResolvers<number>();

    /** The paths changed since the last restart began, in the order they were first reported. */
    private readonly pendingChanges: Set<string> = new Set<string>();

    private hasStarted: boolean = false;
    private ending: DevelopmentEnding | null = null;
    private server: SupervisedDevelopmentProcess | null = null;
    private vite: SupervisedDevelopmentProcess | null = null;
    private sourceWatch: SourceWatch | null = null;
    private changeTimer: ReturnType<typeof setTimeout> | null = null;
    private lockCheckTimer: ReturnType<typeof setTimeout> | null = null;
    private isRestartRunning: boolean = false;
    private isRestartQueued: boolean = false;
    private hasReportedUnreadableStatus: boolean = false;

    /** When the last signal acted on arrived, or `null` before the first. */
    private lastSignalAtMs: number | null = null;
    private boundSignalListeners: ReadonlyArray<{
        readonly signalName: "SIGTERM" | "SIGINT" | "SIGHUP";
        readonly listener: () => void;
    }> = [];

    public constructor(private readonly options: DevelopmentSupervisorOptions)
    {
        this.io = options.io;
        this.spawner = options.spawner ?? new DevelopmentProcessSpawner();
        this.watcher = options.watcher ?? new SourceChangeWatcher();
        this.signaller = options.signaller ?? new ProcessSignaller();
        this.pidFile = options.pidFile ?? new DevelopmentPidFile(options.basePath);
        this.serverPidFile = options.serverPidFile ?? new ServerPidFile(options.basePath);
        this.serverStatusFile = options.serverStatusFile ?? new ServerStatusFile(options.basePath);
        this.reloadMarker = options.reloadMarker ?? new BrowserReloadMarker(options.basePath);
        this.timings = { ...DevelopmentSupervisor.DEFAULT_TIMINGS, ...options.timings };
        this.hotFilePath = new AssetPaths(options.basePath).hotFile;
    }

    /**
     * The supervisor's whole life:
     *
     * - refuses to start while another `dev`, or a server started some
     *   other way, runs from this directory;
     * - says so when the application's env files could not be read, so a
     *   change to `.env` will not apply until `dev` is started again;
     * - claims the lock, and removes a hot file a Vite server that was
     *   killed left behind, which would point pages at a server that is
     *   gone;
     * - binds the signals, starts the checks of its lock and the watch,
     *   then Vite, then the server. The open watch is what keeps this
     *   process running while it waits for a change, with or without a
     *   process running;
     * - restarts the server on each change until it is stopped;
     * - once both processes have gone, closes the watch and its timers,
     *   unbinds the signals and removes its files, the hot file among
     *   them: Vite removes it as it stops, but not when it was killed.
     *
     * Resolves with the exit code: 0 once it was asked to stop and both
     * processes have gone, 1 when it could not start, Vite ended by
     * itself, its lock was lost, or a process could not be stopped.
     */
    public async run(): Promise<number>
    {
        if (this.hasStarted)
        {
            throw new Error("A development supervisor runs once.");
        }

        this.hasStarted = true;

        if (this.anotherSupervisorRuns() || this.aServerAlreadyRuns())
        {
            return ExitCode.Failure;
        }

        this.reportUnreadEnvFiles();
        this.pidFile.write(process.pid);

        try
        {
            rmSync(this.hotFilePath, { force: true });

            this.bindSignalListeners();
            this.scheduleLockCheck();
            this.sourceWatch = this.watcher.watch({
                applicationRoot: this.options.basePath,
                onChange: (relativePath) => this.hearChange(relativePath),
                onFailure: (watchedFolder, failure) => this.reportWatchFailure(watchedFolder, failure),
            });

            this.startVite();
            this.startServer({ isRestart: false });

            return await this.finished.promise;
        }
        finally
        {
            this.releaseEverything();
        }
    }

    private static describeExit(exit: DevelopmentProcessExit): string
    {
        return exit.code !== null
            ? `exited with code ${exit.code}`
            : `was ended by ${exit.signal ?? "a signal"}`;
    }

    private describeFailure(failure: unknown): string
    {
        return this.io.sanitise(ThrownValueDescriber.messageOf(failure));
    }

    /**
     * The lock names a live process other than this one. A lock naming a
     * dead process is a `dev` that was killed, and is taken over: what
     * that `dev` started may still be running, so the line says how that
     * would show.
     */
    private anotherSupervisorRuns(): boolean
    {
        const recordedPid = this.pidFile.read();

        if (recordedPid === null || recordedPid === process.pid)
        {
            return false;
        }

        if (this.signaller.isAlive(recordedPid))
        {
            this.io.error(
                `Another 'voltis dev' (pid ${recordedPid}) already runs from this directory. Stop it first, with ` +
                "Ctrl+C in its terminal."
            );

            return true;
        }

        this.io.warn(
            `The lock at '${this.io.sanitise(this.pidFile.path)}' named pid ${recordedPid}, which is no longer ` +
            "running, so a 'voltis dev' before this one was killed. Its server or its Vite development server may " +
            "still be running. If this start fails because a port is in use, stop them first: the server with " +
            "'bun voltis server:stop', and Vite by ending its process."
        );

        return false;
    }

    /**
     * The server's own lock names a live process: a server started with
     * `serve` or `server:start`, or left by a `dev` that was killed. The
     * server `dev` starts would refuse to run beside it.
     */
    private aServerAlreadyRuns(): boolean
    {
        const recordedPid = this.serverPidFile.read();

        if (recordedPid === null || this.signaller.isAlive(recordedPid) === false)
        {
            return false;
        }

        this.io.error(
            `A server (pid ${recordedPid}) already runs from this directory, and 'voltis dev' starts its own. Stop ` +
            "it first: with Ctrl+C in its terminal, or with 'bun voltis server:stop'."
        );

        return true;
    }

    /**
     * Starts Vite. One that could not be started ends `dev`, since the
     * pages would point at a development server that is not there.
     * Starts nothing for an application with no front end, or once the
     * supervisor is ending, as it is when the application's root could
     * not be watched.
     */
    private startVite(): void
    {
        if (this.ending !== null || this.options.viteCommandLine === null)
        {
            return;
        }

        const start = this.startProcess("Vite development server", this.options.viteCommandLine);

        if (start.outcome === "spawn-failed")
        {
            this.io.error(
                `The Vite development server could not be started (${this.describeFailure(start.failure)}), so ` +
                "'voltis dev' stops."
            );
            void this.stop({ exitCode: ExitCode.Failure, sendsTerminationSignal: true });

            return;
        }

        this.vite = start.supervisedProcess;
    }

    /**
     * Starts the server and, without waiting, watches for it to be
     * listening. A server that could not be started is reported and left
     * stopped, and the next change starts it, as it does a server that
     * ended by itself: `this.server` stays `null`, which is what the next
     * restart reads as no server to stop. Nothing is started once the
     * supervisor is ending.
     */
    private startServer(start: { readonly isRestart: boolean }): void
    {
        if (this.ending !== null)
        {
            return;
        }

        const serverStart = this.startProcess("server", [process.execPath, this.options.entryPath, "serve"]);

        if (serverStart.outcome === "spawn-failed")
        {
            this.io.error(
                `The server could not be started (${this.describeFailure(serverStart.failure)}). It is started ` +
                "again at the next change."
            );

            return;
        }

        this.server = serverStart.supervisedProcess;
        this.observe(this.announceWhenListening(serverStart.supervisedProcess, start));
    }

    /**
     * When the application's env files could not be read, the processes
     * are started with `dev`'s whole environment, which holds the values
     * it read from them as it started. A line says why, and what that
     * means for a change to `.env`.
     */
    private reportUnreadEnvFiles(): void
    {
        const processEnvironment = this.options.processEnvironment;

        if (processEnvironment.outcome === "env-files-unread")
        {
            this.io.warn(
                `The application's env files could not be read (${this.io.sanitise(processEnvironment.reason)}), ` +
                "so the server is started with the values 'voltis dev' read from them as it started. A change to " +
                ".env still restarts the server, but the server keeps those values: start 'voltis dev' again to " +
                "apply one."
            );
        }
    }

    /**
     * Spawns one process and listens for its exit. The caller reports a
     * process that could not be spawned, since only the caller knows
     * what happens next.
     */
    private startProcess(
        label: SupervisedDevelopmentProcess["label"],
        argumentVector: readonly string[]
    ): DevelopmentProcessStartOutcome
    {
        let spawnedProcess: SpawnedDevelopmentProcess;

        try
        {
            spawnedProcess = this.spawner.spawn(
                argumentVector,
                this.options.basePath,
                this.options.processEnvironment.environment
            );
        }
        catch (spawnError)
        {
            return { outcome: "spawn-failed", failure: spawnError };
        }

        const supervisedProcess: SupervisedDevelopmentProcess = {
            label: label,
            process: spawnedProcess,
            hasBeenSentTerminationSignal: false,
            exit: null,
            stopping: null,
        };

        this.observe(spawnedProcess.exited.then((exit) => this.hearExit(supervisedProcess, exit)));

        return { outcome: "started", supervisedProcess: supervisedProcess };
    }

    /**
     * Records the exit, and removes what a server that did not shut
     * down left behind. An exit the supervisor asked for, or one that
     * comes while the supervisor is ending, needs nothing more; any
     * other is judged a moment later.
     */
    private hearExit(supervisedProcess: SupervisedDevelopmentProcess, exit: DevelopmentProcessExit): void
    {
        supervisedProcess.exit = exit;

        if (this.server === supervisedProcess)
        {
            this.server = null;
        }

        if (supervisedProcess.label === "server")
        {
            this.removeFilesLeftBy(supervisedProcess);
        }

        if (this.vite === supervisedProcess)
        {
            this.vite = null;
        }

        if (supervisedProcess.hasBeenSentTerminationSignal === false && this.ending === null)
        {
            this.observe(this.judgeUnrequestedExit(supervisedProcess, exit));
        }
    }

    /**
     * Removes the lock and the status file of a server that exited
     * without removing them, as one does that was killed or that stopped
     * at once on a second signal. They are removed only while the lock
     * still names that server, which this supervisor started and has
     * just seen exit, so nothing a running server wrote is touched. Left
     * in place, they would have the next server report a lock left by a
     * process that is gone.
     */
    private removeFilesLeftBy(server: SupervisedDevelopmentProcess): void
    {
        try
        {
            if (this.serverPidFile.read() === server.process.pid)
            {
                this.serverStatusFile.remove();
                this.serverPidFile.remove();
            }
        }
        catch (removalError)
        {
            this.io.warn(
                `The files the server (pid ${server.process.pid}) left in ` +
                `'${this.io.sanitise(this.serverPidFile.path)}' and beside it could not be removed: ` +
                this.describeFailure(removalError)
            );
        }
    }

    private async judgeUnrequestedExit(
        supervisedProcess: SupervisedDevelopmentProcess,
        exit: DevelopmentProcessExit
    ): Promise<void>
    {
        await this.pause(this.timings.exitJudgementDelayMs);

        if (this.ending !== null)
        {
            return;
        }

        const description = `The ${supervisedProcess.label} ${DevelopmentSupervisor.describeExit(exit)}`;

        if (supervisedProcess.label !== "server")
        {
            this.io.error(`${description}, so 'voltis dev' stops.`);

            // Vite ending with a failure as it starts is most often a port
            // another process holds, and Vite has said so above.
            if (exit.code !== null && exit.code !== 0)
            {
                this.io.comment(
                    "If it said its port is in use, start 'voltis dev' again with --vite-port=<another port>."
                );
            }

            void this.stop({ exitCode: ExitCode.Failure, sendsTerminationSignal: true });

            return;
        }

        const isServerComingBack = this.server !== null || this.isRestartRunning;

        this.io.warn(isServerComingBack ? `${description}.` : `${description}. It is started again at the next change.`);
    }

    /**
     * Waits for the status file to name the started server, which the
     * server writes once it is listening, and for Vite to be listening
     * too, then says so and, after a restart, has the open pages
     * reloaded. The wait ends with no line of its own when the server
     * exits, is asked to stop, or the supervisor ends: each of those is
     * reported where it happens.
     */
    private async announceWhenListening(
        server: SupervisedDevelopmentProcess,
        start: { readonly isRestart: boolean }
    ): Promise<void>
    {
        const startedAtMs = performance.now();

        for (;;)
        {
            if (server.exit !== null || server.hasBeenSentTerminationSignal || this.ending !== null)
            {
                return;
            }

            const snapshot = this.readServerStatus();
            const elapsedMs = Math.round(performance.now() - startedAtMs);

            if (snapshot !== null && snapshot.pid === server.process.pid && this.isFrontEndServed())
            {
                this.announceListening(server, snapshot, start, elapsedMs);

                return;
            }

            if (elapsedMs >= this.timings.listeningWaitMs)
            {
                this.io.warn(
                    `The server (pid ${server.process.pid}) and the front end were not both ready ${elapsedMs} ms ` +
                    "after the server was started, so the open pages are not reloaded for this start. The server is " +
                    "left running."
                );

                return;
            }

            await this.pause(this.timings.listeningPollIntervalMs);
        }
    }

    /**
     * Whether pages can load their front-end files: there is no Vite to
     * wait for, or Vite's plugin has written the hot file, which it does
     * once Vite is listening.
     */
    private isFrontEndServed(): boolean
    {
        return this.vite === null || existsSync(this.hotFilePath);
    }

    private announceListening(
        server: SupervisedDevelopmentProcess,
        snapshot: ServerStatusSnapshot,
        start: { readonly isRestart: boolean },
        elapsedMs: number
    ): void
    {
        const applicationUrl = this.addressToOpen(snapshot);

        if (start.isRestart === false)
        {
            this.io.info(
                this.vite === null
                    ? `The application is at ${applicationUrl}.`
                    : `The application is at ${applicationUrl}. The address Vite prints is its own, for the ` +
                        "front-end files: open the application's."
            );

            return;
        }

        if (this.vite === null)
        {
            this.io.info(`The server is listening again at ${applicationUrl}, ${elapsedMs} ms after it was started.`);

            return;
        }

        try
        {
            this.reloadMarker.write(server.process.pid);
        }
        catch (markerError)
        {
            this.io.warn(
                `The server is listening again at ${applicationUrl}, but the open pages could not be told to ` +
                `reload: ${this.describeFailure(markerError)}`
            );

            return;
        }

        this.io.info(
            `The server is listening again at ${applicationUrl}, ${elapsedMs} ms after it was started. The open ` +
            "pages are reloaded."
        );
    }

    /**
     * The address to open the application at, sanitised for the
     * terminal: the one the server records, with `127.0.0.1` in place of
     * an every-address host (`ReachableServerUrl`). An address that does
     * not parse is shown as the status file holds it.
     */
    private addressToOpen(snapshot: ServerStatusSnapshot): string
    {
        return this.io.sanitise(ReachableServerUrl.of(snapshot.url));
    }

    /**
     * The server's status, or `null` when there is none to read. A file
     * that cannot be read is reported once, since the supervisor then
     * never sees a server become ready and no page is reloaded.
     */
    private readServerStatus(): ServerStatusSnapshot | null
    {
        try
        {
            return this.serverStatusFile.read();
        }
        catch (readError)
        {
            if (this.hasReportedUnreadableStatus === false)
            {
                this.hasReportedUnreadableStatus = true;
                this.io.warn(
                    `The server's status file at '${this.io.sanitise(this.serverStatusFile.path)}' could not be ` +
                    `read (${this.describeFailure(readError)}), so 'voltis dev' cannot see the server become ready: ` +
                    "open pages are not reloaded after a restart, and a server is given the default time to stop."
                );
            }

            return null;
        }
    }

    private hearChange(relativePath: string): void
    {
        if (this.ending !== null || WatchedSourcePaths.restartsServer(relativePath) === false)
        {
            return;
        }

        this.pendingChanges.add(relativePath);
        this.clearChangeTimer();
        this.changeTimer = setTimeout(
            () => this.restartForPendingChanges(),
            this.timings.changeSettlingWindowMs
        );
        this.changeTimer.unref();
    }

    private restartForPendingChanges(): void
    {
        this.changeTimer = null;

        const changedPaths = [...this.pendingChanges];

        this.pendingChanges.clear();

        if (this.ending !== null || changedPaths.length === 0)
        {
            return;
        }

        this.io.info(`Changed: ${this.describeChanges(changedPaths)}.`);

        if (this.isRestartRunning)
        {
            this.isRestartQueued = true;

            return;
        }

        this.isRestartRunning = true;
        this.observe(this.runRestarts());
    }

    private describeChanges(changedPaths: readonly string[]): string
    {
        const namedPaths = changedPaths
            .slice(0, DevelopmentSupervisor.MAXIMUM_NAMED_CHANGES)
            .map((changedPath) => this.io.sanitise(changedPath))
            .join(", ");
        const unnamedCount = changedPaths.length - DevelopmentSupervisor.MAXIMUM_NAMED_CHANGES;

        return unnamedCount > 0 ? `${namedPaths} and ${unnamedCount} more` : namedPaths;
    }

    /**
     * Stops the running server and starts it again, and once more for
     * as long as a change arrived meanwhile. A server that survives even
     * `SIGKILL` ends `dev`: a second server could not start beside it.
     */
    private async runRestarts(): Promise<void>
    {
        try
        {
            do
            {
                this.isRestartQueued = false;

                const runningServer = this.server;

                if (runningServer === null)
                {
                    this.io.comment("Starting the server...");
                }
                else
                {
                    this.io.comment("Restarting the server...");

                    if (await this.stopProcess(runningServer) === false)
                    {
                        void this.stop({ exitCode: ExitCode.Failure, sendsTerminationSignal: true });

                        return;
                    }
                }

                if (this.ending !== null)
                {
                    return;
                }

                this.startServer({ isRestart: true });
            }
            while (this.isRestartQueued && this.ending === null);
        }
        finally
        {
            this.isRestartRunning = false;
        }
    }

    /**
     * Stops one process, resolving with whether it has gone. A stop
     * already in progress for it is joined, never started again.
     */
    private stopProcess(supervisedProcess: SupervisedDevelopmentProcess): Promise<boolean>
    {
        supervisedProcess.stopping ??= this.runStop(supervisedProcess, { sendsTerminationSignal: true });

        return supervisedProcess.stopping;
    }

    /**
     * One process's stop: `SIGTERM` when the supervisor is the one to
     * send it, a wait for as long as the process may take, then
     * `SIGKILL`. A process the supervisor did not send `SIGTERM`,
     * because a terminal's `Ctrl+C` should have reached it, and that is
     * still running once its wait is over is sent `SIGTERM` then, and
     * waited for once more before it is killed.
     *
     * The wait is read before the signal is sent, since a stopping
     * server removes the status file that holds it.
     */
    private async runStop(
        supervisedProcess: SupervisedDevelopmentProcess,
        stop: { readonly sendsTerminationSignal: boolean }
    ): Promise<boolean>
    {
        const stopWaitMs = this.stopWaitMsFor(supervisedProcess);
        const spawnedProcess = supervisedProcess.process;

        if (stop.sendsTerminationSignal)
        {
            this.sendTerminationSignalOnce(supervisedProcess);
        }

        if (await PromiseSettlement.settledWithin(spawnedProcess.exited, stopWaitMs))
        {
            return true;
        }

        if (supervisedProcess.hasBeenSentTerminationSignal === false)
        {
            this.io.warn(
                `The ${supervisedProcess.label} (pid ${spawnedProcess.pid}) is still running ${stopWaitMs} ms after the ` +
                "interrupt, which it may never have received, so it is sent SIGTERM."
            );
            this.sendTerminationSignalOnce(supervisedProcess);

            if (await PromiseSettlement.settledWithin(spawnedProcess.exited, stopWaitMs))
            {
                return true;
            }
        }

        this.io.warn(
            `The ${supervisedProcess.label} (pid ${spawnedProcess.pid}) did not stop within ${stopWaitMs} ms, so it is killed.`
        );
        this.sendSignal(supervisedProcess, "SIGKILL");

        if (await PromiseSettlement.settledWithin(spawnedProcess.exited, this.timings.forcedKillWaitMs))
        {
            return true;
        }

        this.io.error(
            `The ${supervisedProcess.label} (pid ${spawnedProcess.pid}) did not exit even after SIGKILL. Stop it by hand ` +
            "before 'voltis dev' is started again."
        );

        return false;
    }

    /**
     * How long a process may take to exit once it is asked to stop. For
     * the server it is the shutdown time the server recorded in its
     * status file, with the same allowance `server:stop` adds, or that
     * command's fallback when the file does not name this server, as
     * before it is listening.
     */
    private stopWaitMsFor(supervisedProcess: SupervisedDevelopmentProcess): number
    {
        if (supervisedProcess.label !== "server")
        {
            return this.timings.viteStopWaitMs;
        }

        const snapshot = this.readServerStatus();

        if (snapshot === null || snapshot.pid !== supervisedProcess.process.pid)
        {
            return this.timings.serverFallbackStopWaitMs;
        }

        return Math.min(
            snapshot.resolvedShutdownTimeoutMs + this.timings.serverStopAllowanceMs,
            PromiseSettlement.MAX_WINDOW_MS
        );
    }

    /**
     * Send `SIGTERM` unless the supervisor has already sent it: the
     * server takes a second as an order to stop at once.
     */
    private sendTerminationSignalOnce(supervisedProcess: SupervisedDevelopmentProcess): void
    {
        if (supervisedProcess.hasBeenSentTerminationSignal)
        {
            return;
        }

        supervisedProcess.hasBeenSentTerminationSignal = true;
        this.sendSignal(supervisedProcess, "SIGTERM");
    }

    private sendSignal(supervisedProcess: SupervisedDevelopmentProcess, signalName: "SIGTERM" | "SIGKILL"): void
    {
        try
        {
            supervisedProcess.process.signal(signalName);
        }
        catch (signalError)
        {
            this.io.warn(
                `The ${supervisedProcess.label} (pid ${supervisedProcess.process.pid}) could not be sent ` +
                `${signalName}: ${this.describeFailure(signalError)}`
            );
        }
    }

    /**
     * Ends the supervisor: no more restarts, each running process
     * stopped, and {@link finished} settled with the exit code, which is
     * a failure when a process could not be stopped. A second call does
     * nothing: the first ending stands.
     */
    private async stop(ending: DevelopmentEnding): Promise<void>
    {
        if (this.ending !== null)
        {
            return;
        }

        this.ending = ending;
        this.clearChangeTimer();
        this.clearLockCheckTimer();
        this.sourceWatch?.close();

        const runningProcesses = [this.server, this.vite].filter(
            (supervisedProcess) => supervisedProcess !== null
        );

        try
        {
            const haveGone = await Promise.all(runningProcesses.map((supervisedProcess) =>
            {
                supervisedProcess.stopping ??= this.runStop(supervisedProcess, {
                    sendsTerminationSignal: ending.sendsTerminationSignal,
                });

                return supervisedProcess.stopping;
            }));

            this.finished.resolve(haveGone.includes(false) ? ExitCode.Failure : ending.exitCode);
        }
        catch (stopError)
        {
            this.finished.reject(stopError);
        }
    }

    private bindSignalListeners(): void
    {
        const terminationListener = (): void => this.hearSignal("SIGTERM");
        const interruptListener = (): void => this.hearSignal("SIGINT");
        const hangUpListener = (): void => this.hearSignal("SIGHUP");

        process.on("SIGTERM", terminationListener);
        process.on("SIGINT", interruptListener);
        process.on("SIGHUP", hangUpListener);

        this.boundSignalListeners = [
            { signalName: "SIGTERM", listener: terminationListener },
            { signalName: "SIGINT", listener: interruptListener },
            { signalName: "SIGHUP", listener: hangUpListener },
        ];
    }

    private detachSignalListeners(): void
    {
        for (const { signalName, listener } of this.boundSignalListeners)
        {
            process.off(signalName, listener);
        }

        this.boundSignalListeners = [];
    }

    /**
     * The first signal ends the supervisor. `SIGINT` is taken for a
     * terminal's `Ctrl+C`, which the server and Vite received
     * themselves, so they are sent nothing; `SIGTERM` and `SIGHUP` may
     * have reached this process alone, so each running process is sent
     * `SIGTERM`.
     *
     * A later `SIGTERM` or `SIGHUP` is passed on to each process still
     * running as `SIGTERM`. To a server the supervisor has already sent
     * `SIGTERM`, it is the second, which stops the server at once. A
     * later `SIGINT` is not passed on: a second `Ctrl+C` reaches them
     * directly.
     * Any signal inside {@link DUPLICATE_SIGNAL_DELIVERY_WINDOW_MS} of
     * the last one acted on is a copy of it, and ignored.
     */
    private hearSignal(signalName: "SIGTERM" | "SIGINT" | "SIGHUP"): void
    {
        const nowMs = performance.now();
        const lastSignalAtMs = this.lastSignalAtMs;

        if (
            lastSignalAtMs !== null
            && nowMs - lastSignalAtMs < this.timings.duplicateSignalWindowMs
        )
        {
            return;
        }

        this.lastSignalAtMs = nowMs;

        if (lastSignalAtMs === null)
        {
            this.io.comment(`Received ${signalName}: stopping once the server has shut down.`);
            void this.stop({ exitCode: ExitCode.Success, sendsTerminationSignal: signalName !== "SIGINT" });

            return;
        }

        if (signalName === "SIGINT")
        {
            return;
        }

        this.io.warn(`Received ${signalName} again, so each process still running is told to stop at once.`);

        for (const supervisedProcess of [this.server, this.vite])
        {
            if (supervisedProcess !== null)
            {
                supervisedProcess.hasBeenSentTerminationSignal = true;
                this.sendSignal(supervisedProcess, "SIGTERM");
            }
        }
    }

    /**
     * A folder that cannot be watched is reported, and a change in it no
     * longer restarts the server. The application's root is the
     * exception, and ends `dev`: its watcher sees `main.ts`,
     * `env.schema.ts` and `.env`, watches a removed folder afresh once it
     * is back, and keeps this process running while it waits, so `dev`
     * stops rather than run on a watch that misses changes.
     */
    private reportWatchFailure(watchedFolder: string, failure: unknown): void
    {
        if (watchedFolder === WatchedSourcePaths.ROOT_FOLDER)
        {
            this.io.error(
                `The application's root could not be watched (${this.describeFailure(failure)}), so a change can ` +
                "no longer restart the server, and 'voltis dev' stops."
            );
            void this.stop({ exitCode: ExitCode.Failure, sendsTerminationSignal: true });

            return;
        }

        this.io.warn(
            `The folder '${this.io.sanitise(watchedFolder)}' could not be watched (${this.describeFailure(failure)}), ` +
            "so a change in it does not restart the server. Start 'voltis dev' again once the cause is fixed."
        );
    }

    /** Arms the next check of the lock, on a timer that never keeps this process running by itself. */
    private scheduleLockCheck(): void
    {
        this.lockCheckTimer = setTimeout(() =>
        {
            this.lockCheckTimer = null;
            this.stopWhenLockIsLost();
        }, this.timings.lockCheckIntervalMs);
        this.lockCheckTimer.unref();
    }

    /**
     * Ends `dev` when its lock no longer names this process, and arms
     * the next check when it does. No check runs once the supervisor is
     * ending, since {@link stop} clears the timer: the lock is then the
     * supervisor's own to remove.
     */
    private stopWhenLockIsLost(): void
    {
        const whatWasLost = this.describeLostLock();

        if (whatWasLost === null)
        {
            this.scheduleLockCheck();

            return;
        }

        const whatIsStopped = this.vite === null ? "the server" : "the server and Vite";

        this.io.error(
            `${whatWasLost} The folder storage/framework holds the files this run works through: its lock, the ` +
            "server's process id and status, and the address pages load the front end from. 'voltis dev' cannot " +
            `carry on without them, so it stops, and stops ${whatIsStopped} with it. Start 'voltis dev' again, ` +
            "which writes the files afresh. While it runs, leave storage/framework as it is: stop 'voltis dev' " +
            "first to clear anything there."
        );
        
        void this.stop({ exitCode: ExitCode.Failure, sendsTerminationSignal: true });
    }

    /**
     * What happened to the lock, as the sentence the error starts with,
     * or `null` while the lock still names this process: its folder was
     * removed, the file alone was, another process wrote it, or it
     * cannot be read.
     */
    private describeLostLock(): string | null
    {
        const lockPath = this.io.sanitise(this.pidFile.path);
        const lockFolder = this.io.sanitise(dirnamePath(this.pidFile.path));
        let recordedPid: number | null;

        try
        {
            recordedPid = this.pidFile.read();
        }
        catch (readError)
        {
            return (
                `The lock of this 'voltis dev' at '${lockPath}' can no longer be read ` +
                `(${this.describeFailure(readError)}).`
            );
        }

        if (recordedPid === process.pid)
        {
            return null;
        }

        if (recordedPid !== null)
        {
            return (
                `The lock of this 'voltis dev' (pid ${process.pid}) at '${lockPath}' now names pid ${recordedPid}, ` +
                "so it was written again while 'voltis dev' was running."
            );
        }

        if (existsSync(dirnamePath(this.pidFile.path)) === false)
        {
            return `The folder '${lockFolder}' was removed while 'voltis dev' was running.`;
        }

        return `The lock of this 'voltis dev' at '${lockPath}' was removed while 'voltis dev' was running.`;
    }

    /**
     * Reports a fault in the supervisor's own work and ends it, stopping
     * both processes. Without this an error thrown in work nothing
     * awaits would end this process and leave the server and Vite
     * running with nothing supervising them.
     */
    private observe(work: Promise<unknown>): void
    {
        work.catch((fault: unknown) =>
        {
            this.io.error(`'voltis dev' failed, and stops: ${this.describeFailure(fault)}`);
            void this.stop({ exitCode: ExitCode.Failure, sendsTerminationSignal: true });
        });
    }

    /** A wait that never keeps this process running by itself. */
    private pause(durationMs: number): Promise<void>
    {
        return new Promise<void>((resolve) =>
        {
            setTimeout(resolve, durationMs).unref();
        });
    }

    private clearChangeTimer(): void
    {
        if (this.changeTimer !== null)
        {
            clearTimeout(this.changeTimer);
            this.changeTimer = null;
        }
    }

    private clearLockCheckTimer(): void
    {
        if (this.lockCheckTimer !== null)
        {
            clearTimeout(this.lockCheckTimer);
            this.lockCheckTimer = null;
        }
    }

    /**
     * Closes everything the supervisor opened, on every way out of
     * {@link run}. Its files are removed only when the lock still names
     * this process: a lock another `dev` took over is left to it, and
     * so are the files beside a lock that cannot be read.
     */
    private releaseEverything(): void
    {
        this.clearChangeTimer();
        this.clearLockCheckTimer();
        this.sourceWatch?.close();
        this.sourceWatch = null;
        this.detachSignalListeners();

        if (this.lockNamesThisProcessAtTheEnd())
        {
            rmSync(this.hotFilePath, { force: true });
            this.reloadMarker.remove();
            this.pidFile.remove();
        }
    }

    /**
     * Whether the lock names this process as the run ends. A lock that
     * cannot be read is reported and counts as not this process's, so
     * the run still ends with its exit code and removes nothing.
     */
    private lockNamesThisProcessAtTheEnd(): boolean
    {
        try
        {
            return this.pidFile.read() === process.pid;
        }
        catch (readError)
        {
            this.io.warn(
                `The lock at '${this.io.sanitise(this.pidFile.path)}' could not be read as 'voltis dev' ended ` +
                `(${this.describeFailure(readError)}), so the files beside it are left where they are.`
            );

            return false;
        }
    }
}
