import { afterEach } from "bun:test";
import { rm } from "node:fs/promises";
import { isAbsolute as isAbsolutePath, join as joinPath } from "node:path";

import { ReachableServerUrl } from "#voltis/modules/Console/ServerControl/ReachableServerUrl";
import { ExitSignalName } from "#voltis/modules/Server/Instance/ExitSignalName";
import { ServerStatusFile } from "#voltis/modules/Server/Instance/ServerStatusFile";
import { FixtureComposer } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SubprocessRun } from "#voltis/modules/Testing/Internal/Process/SubprocessRun";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/** The signals a test delivers to a spawned app. */
export type SubprocessSignal = "SIGTERM" | "SIGINT" | "SIGHUP" | "SIGKILL";

/**
 * What `start()` waits for before it resolves:
 *
 * - `http-server`: the framework's "HTTP server started on <host>:<port>"
 *   line, which also gives `baseUrl` the port the OS assigned. It is read
 *   as the console's line formatter writes it, so an app whose logger
 *   writes JSON, as an app in production does, is waited for with
 *   `status-file`.
 * - `status-file`: the server status file the app writes as soon as it
 *   binds (`storage/framework/server.status.json`, read through
 *   `ServerStatusFile`), once it names this process, which gives
 *   `baseUrl` the address it serves on. It is the record `server:start`
 *   waits for, and an app writes it whether it calls `run()` itself or
 *   runs `serve`, which prints its startup box in place of the server's
 *   line.
 * - `output`: `fragment` in the app's stdout, such as a command's own line
 *   or a log line saying a worker is taking jobs.
 * - `spawned`: nothing; `start()` resolves once the process is spawned, for
 *   an app the test expects to fail, or one whose exit is all it asserts.
 */
export type SubprocessReadiness =
    | { readonly kind: "http-server" }
    | { readonly kind: "status-file" }
    | { readonly kind: "output"; readonly fragment: string }
    | { readonly kind: "spawned" };

/**
 * How a spawned app's process ended. Both halves matter: `exitCode` is the
 * code the app chose for itself, while a non-null `signalCode` means the app
 * never got to choose — the signal's default disposition killed it. A
 * graceful shutdown always shows a code and no signal.
 */
export type SubprocessExit = {
    readonly exitCode: number | null;
    readonly signalCode: string | null;
};

export type SubprocessAppOptions = {
    /** Extra environment for the child, layered over the minimal environment it inherits. */
    readonly env?: Readonly<Record<string, string>>;

    /**
     * The script `bun` runs, as a path from the application root:
     * `main.ts` when not given, or `dist/main.compiled.js` for the bundle
     * `voltis build` writes, run as a deploy runs it.
     */
    readonly entry?: string;

    /**
     * A program run in place of `bun` and an entry, as a path from the
     * application root: `dist/app`, the single executable
     * `voltis build --compile` writes. The arguments follow it. It is
     * given in place of `entry` and `bunCommand`, never beside either.
     */
    readonly executable?: string;

    /**
     * A command of Bun's own, run in place of an entry: `run`, for a
     * script of the app's `package.json` (`bun run build`), or `add`, to
     * install a package. The arguments follow it. It is given in place of
     * `entry` and `executable`, never beside either.
     */
    readonly bunCommand?: string;

    /**
     * The arguments after the entry, as a command line gives them: none
     * (the default) serves the app, and `["queue:work", "--queue=documents"]`
     * runs that command.
     */
    readonly arguments?: readonly string[];

    /** What `start()` waits for; the HTTP server line by default. */
    readonly readiness?: SubprocessReadiness;

    /** How long the readiness may take to appear before `start()` fails. */
    readonly readyTimeoutMs?: number;
};

/** What `runToExit()` spawns, and how long it waits for the process to exit. */
export type SubprocessRunOptions = {
    /** Extra environment for the child, layered over the minimal environment it inherits. */
    readonly env?: Readonly<Record<string, string>>;

    /** The script `bun` runs, as a path from the application root; `main.ts` when not given, as for `start()`. */
    readonly entry?: string;

    /** A command of Bun's own, run in place of an entry, as for `start()`. */
    readonly bunCommand?: string;

    /** The arguments after the entry, as for `start()`. */
    readonly arguments?: readonly string[];

    /**
     * How long the process may run before the wait fails, naming its pid
     * and everything it wrote; `waitForExit()`'s default when not given.
     */
    readonly exitTimeoutMs?: number;
};

/**
 * A fixture application running in its own OS process, shared by every tier
 * that needs one: the feature tier's signal and server-control suites, the
 * queue's worker and supervisor suites, and the release tooling, whose
 * installed-app check runs a new app's commands and serves its build.
 *
 * An app booted in-process cannot reach process-level behaviour — signal
 * delivery, exit codes, and the diagnostics the framework writes straight to
 * stderr moments before `process.exit`. This harness spawns a fixture's own
 * `main.ts` instead, or the built bundle a case names as its entry, with
 * the command line a test gives it, and drives it exactly as an operator
 * (or an orchestrator) would: real signals in, real exit code out.
 *
 * Two deliberate choices shape it:
 *
 * - **The fixture's entry is spawned directly** (`bun main.ts`), never via
 *   `voltis serve`. A wrapper process would die of SIGINT's own default
 *   disposition on a second press and mask the behaviour of the application
 *   underneath — the very thing these tests exist to observe.
 * - **The child gets its own process group** (`detached`), so a signal can be
 *   delivered to the group, which is what a terminal's Ctrl+C does. Signalling
 *   the group of a child that shared the runner's group would signal the test
 *   runner itself.
 */
export class SubprocessApp
{
    public static readonly displayName: string = "SubprocessApp";

    // Every spawned app is tracked so the teardown afterEach can guarantee no
    // child outlives its test — an orphaned app would hold its port and keep
    // writing into a pipe nobody reads.
    private static readonly activeSubprocessApps = new Set<SubprocessApp>();

    private static readonly DEFAULT_READY_TIMEOUT_MS: number = 30_000;
    private static readonly READY_POLL_INTERVAL_MS: number = 20;
    // Ceiling on any wait for the child to exit. Generous against the
    // slowest legitimate graceful shutdown a test drives, but bounded: a
    // wait that expires throws a diagnostic naming the surviving pid
    // instead of hanging the whole test file on an unbounded await.
    private static readonly EXIT_WAIT_TIMEOUT_MS: number = 20_000;
    // After a SIGKILL nothing legitimate is slow — only pipe draining
    // remains, so the teardown wait is far tighter.
    private static readonly TERMINATE_WAIT_TIMEOUT_MS: number = 5_000;

    /**
     * How long the output of a child that has exited may take to drain
     * before it is judged: long enough for what its pipes still hold, and
     * bounded, since a grandchild can hold a pipe open.
     */
    private static readonly EXITED_OUTPUT_DRAIN_TIMEOUT_MS: number = 5_000;

    private static readonly DEFAULT_READINESS: SubprocessReadiness = { kind: "http-server" };

    /** The script `bun` runs when a case names no entry: the fixture's own `main.ts`. */
    private static readonly DEFAULT_ENTRY: string = "main.ts";

    // The framework's own startup line, which also carries the OS-assigned
    // port the fixture bound (its configured `app.port` is 0). Anchored to
    // the line terminator: the pattern runs against an accumulating pipe
    // buffer, and without the anchor a poll landing mid-chunk could
    // capture a TRUNCATED port ("...:5" of ":5341") and point every
    // subsequent fetch at a port the app never bound.
    private static readonly SERVER_READY_PATTERN: RegExp = /HTTP server started on (\S+?):(\d+)\r?\n/;

    private readonly childProcess: Bun.Subprocess<"ignore", "pipe", "pipe">;
    private readonly applicationRootPath: string;
    private readonly outputPumps: readonly Promise<void>[];

    /**
     * The `performance.now()` reading taken just before the process was
     * spawned, which a finished run's time is measured from.
     */
    private readonly spawnedAtMs: number;

    private capturedStandardOutput: string = "";
    private capturedStandardError: string = "";
    private servedBaseUrl: string | null = null;

    private constructor(
        childProcess: Bun.Subprocess<"ignore", "pipe", "pipe">,
        applicationRootPath: string,
        spawnedAtMs: number
    )
    {
        this.childProcess = childProcess;
        this.applicationRootPath = applicationRootPath;
        this.spawnedAtMs = spawnedAtMs;
        // Start draining both pipes immediately: a child whose stdout pipe
        // fills would block on its next write, which would look exactly like
        // a hung shutdown.
        this.outputPumps = [
            this.pumpStandardOutput(childProcess.stdout),
            this.pumpStandardError(childProcess.stderr),
        ];
    }

    /**
     * Spawn the app at `applicationRoot` — the absolute path a
     * `FixtureComposer.compose(...)` call returns — and resolve once its
     * readiness is seen: by default the framework's own
     * "HTTP server started on <host>:<port>" line, which also carries the
     * OS-assigned port. A child that never becomes ready fails loud with
     * everything it wrote, so a broken app surfaces as a readable error
     * rather than a mystery timeout.
     */
    public static async start(applicationRoot: string, options: SubprocessAppOptions = {}): Promise<SubprocessApp>
    {
        // A relative path would silently resolve against the runner's cwd —
        // teardown would then rm a storage/ tree somewhere it never meant to
        // touch. Compose a root and pass it through.
        if (isAbsolutePath(applicationRoot) === false)
        {
            throw new Error(
                `SubprocessApp.start() needs an absolute application root, got "${applicationRoot}". ` +
                `Compose one with FixtureComposer.compose(...).`
            );
        }

        const spawnedAtMs = performance.now();
        const childProcess = Bun.spawn({
            cmd: SubprocessApp.commandLineFor(applicationRoot, options),
            cwd: applicationRoot,
            env: { ...SubprocessApp.minimalSpawnEnvironment(), ...(options.env ?? {}) },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            // Own process group — see the class docblock.
            detached: true,
        });

        const subprocessApp = new SubprocessApp(childProcess, applicationRoot, spawnedAtMs);

        // Tracked before readiness is awaited: a fixture that fails to boot
        // must still be torn down by the afterEach rather than orphaned.
        SubprocessApp.activeSubprocessApps.add(subprocessApp);

        await subprocessApp.awaitReadiness(
            options.readiness ?? SubprocessApp.DEFAULT_READINESS,
            options.readyTimeoutMs ?? SubprocessApp.DEFAULT_READY_TIMEOUT_MS
        );

        return subprocessApp;
    }

    /**
     * The command line `start()` spawns, the arguments last: the app's own
     * executable, `bun` and a command of its own, or `bun` and the entry.
     */
    private static commandLineFor(applicationRoot: string, options: SubprocessAppOptions): string[]
    {
        const commandArguments = options.arguments ?? [];
        const namedStarts = [
            options.executable === undefined ? null : `the executable "${options.executable}"`,
            options.entry === undefined ? null : `the entry "${options.entry}"`,
            options.bunCommand === undefined ? null : `the Bun command "${options.bunCommand}"`,
        ].filter((namedStart) => namedStart !== null);

        if (namedStarts.length > 1)
        {
            throw new Error(
                `SubprocessApp.start() was given ${namedStarts.join(" and ")}. ` +
                "Each is run in place of the others, so name one."
            );
        }

        if (options.executable !== undefined)
        {
            return [joinPath(applicationRoot, options.executable), ...commandArguments];
        }

        if (options.bunCommand !== undefined)
        {
            return ["bun", options.bunCommand, ...commandArguments];
        }

        return ["bun", options.entry ?? SubprocessApp.DEFAULT_ENTRY, ...commandArguments];
    }

    /**
     * Spawn one command of the app at `applicationRoot` (an absolute path,
     * as for `start()`) with the arguments and environment given, wait for
     * it to exit, and hand back the finished run: its exit, both streams,
     * its pid and how long it ran. The child gets the same hermetic
     * environment `start()` gives, and is tracked the same way, so the
     * teardown `installTeardown()` installs kills a process whose wait
     * failed.
     */
    public static async runToExit(applicationRoot: string, options: SubprocessRunOptions = {}): Promise<SubprocessRun>
    {
        const { exitTimeoutMs, ...commandOptions } = options;
        const command = await SubprocessApp.start(applicationRoot, { ...commandOptions, readiness: { kind: "spawned" } });

        return await command.waitForFinishedRun(exitTimeoutMs);
    }

    /**
     * The address the app serves on, known only when `start()` waited for
     * the HTTP server line or the server status file.
     */
    public get baseUrl(): string
    {
        if (this.servedBaseUrl === null)
        {
            throw new Error(
                "This SubprocessApp has no address: only an app started with the http-server readiness " +
                "(the default) or the status-file readiness reports the address it bound."
            );
        }

        return this.servedBaseUrl;
    }

    /** The spawned process's id, for a test that signals it alone or checks whether it is still running. */
    public get pid(): number
    {
        return this.childProcess.pid;
    }

    /** Everything the app has written to stdout so far (INFO and below). */
    public get standardOutput(): string
    {
        return this.capturedStandardOutput;
    }

    /** Everything the app has written to stderr so far (WARN and above). */
    public get standardError(): string
    {
        return this.capturedStandardError;
    }

    /** Send a real HTTP request to the spawned app over loopback. */
    public fetch(path: string, init: RequestInit = {}): Promise<Response>
    {
        return fetch(new URL(path, this.baseUrl).href, init);
    }

    /**
     * Deliver a signal to the app's whole process group — the delivery shape a
     * terminal uses for Ctrl+C, and the one the framework's duplicate-delivery
     * window exists to cope with.
     */
    public signal(signalName: SubprocessSignal): void
    {
        process.kill(-this.childProcess.pid, signalName);
    }

    /**
     * Wait until the app's captured stdout contains `fragment` — the
     * deterministic handshake for "the child has demonstrably reached this
     * point" (a fixture marker line, a framework log line), replacing
     * wall-clock sleeps that would race the child on a loaded machine.
     * Fails loud with everything captured so far when the fragment never
     * appears, or when the app exits before writing it.
     */
    public async waitForStandardOutput(fragment: string, timeoutMs: number = 5_000): Promise<void>
    {
        const deadline = performance.now() + timeoutMs;

        while (performance.now() < deadline)
        {
            if (this.capturedStandardOutput.includes(fragment))
            {
                return;
            }

            if (this.hasExited())
            {
                await this.drainOutputOfExitedChild();

                if (this.capturedStandardOutput.includes(fragment))
                {
                    return;
                }

                throw new Error(this.describeOutputWaitFailure(fragment, "the app exited before writing it"));
            }

            await Bun.sleep(SubprocessApp.READY_POLL_INTERVAL_MS);
        }

        throw new Error(
            this.describeOutputWaitFailure(fragment, `it never appeared within ${timeoutMs}ms`)
        );
    }

    /**
     * Wait for the app to exit and report how it ended. Resolves only once the
     * output pumps have drained too, so the captured stdout / stderr include
     * every line written on the way out. Bounded — a child that outlives
     * `timeoutMs` fails the wait with a diagnostic instead of hanging the
     * test on an unbounded await.
     */
    public async waitForExit(timeoutMs: number = SubprocessApp.EXIT_WAIT_TIMEOUT_MS): Promise<SubprocessExit>
    {
        await this.awaitExitAndDrainedOutput(timeoutMs, "waiting for the app to exit");

        return {
            exitCode: this.childProcess.exitCode,
            signalCode: ExitSignalName.of(this.childProcess.signalCode),
        };
    }

    /**
     * Wait for the app to exit, as {@link waitForExit} does, and hand back
     * the finished run: its exit, everything it wrote, its pid, and the
     * time from just before it was spawned until its output had drained.
     * For a process the case started itself, such as a worker it waited to
     * see taking jobs; `runToExit()` spawns and waits in one call.
     */
    public async waitForFinishedRun(timeoutMs: number = SubprocessApp.EXIT_WAIT_TIMEOUT_MS): Promise<SubprocessRun>
    {
        const exit = await this.waitForExit(timeoutMs);

        return new SubprocessRun({
            pid: this.childProcess.pid,
            exit: exit,
            standardOutput: this.capturedStandardOutput,
            standardError: this.capturedStandardError,
            elapsedMs: performance.now() - this.spawnedAtMs,
        });
    }

    /**
     * Guaranteed teardown: SIGKILL the process group AND the pid itself if
     * the app is still running, then remove the `storage/` directory its
     * boot wrote (the dependency-map cache), leaving the fixture tree as it
     * was found. The exit wait is bounded — the one path that exists to
     * guarantee no orphan must itself be unable to stall.
     */
    public async terminate(): Promise<void>
    {
        try
        {
            this.killIfRunning();

            await this.awaitExitAndDrainedOutput(SubprocessApp.TERMINATE_WAIT_TIMEOUT_MS, "terminating the app");
            await rm(joinPath(this.applicationRootPath, "storage"), { recursive: true, force: true });
        }
        finally
        {
            // Untracked even when teardown fails, so one broken teardown is
            // surfaced once rather than retried by every later afterEach.
            SubprocessApp.activeSubprocessApps.delete(this);
        }
    }

    /**
     * Tear down every app spawned this test. Each is torn down independently
     * so one failure cannot orphan the rest; failures are collected and
     * rethrown once all have settled.
     */
    public static async terminateAll(): Promise<void>
    {
        const outcomes = await Promise.allSettled(
            [...SubprocessApp.activeSubprocessApps].map((subprocessApp) => subprocessApp.terminate())
        );

        const failures = outcomes
            .filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected")
            .map((outcome) => outcome.reason);

        if (failures.length > 0)
        {
            throw new AggregateError(
                failures,
                `SubprocessApp.terminateAll: ${failures.length} app(s) failed to terminate cleanly.`
            );
        }
    }

    /**
     * Install the guaranteed-teardown afterEach for the enclosing `describe`
     * block. Call once at the top of the block — a leaked child process must
     * never survive its test.
     *
     * Composed fixture roots are removed here too, every composer's, strictly
     * after this hook's own children are terminated: a subprocess-only suite
     * boots nothing in-process, so it installs no other cleanup hook (the
     * feature tier's `FeatureTestHarness.installIsolation()`, say), and this
     * teardown is its only one.
     *
     * In a suite that ALSO installs a hook that removes composed roots,
     * registration order is load-bearing: Bun runs afterEach hooks in
     * registration order, so install THIS hook first, or a still-serving
     * child has the root removed from under it before the SIGKILL arrives.
     * Root removal is idempotent, so the other hook running afterwards never
     * double-removes.
     */
    public static installTeardown(): void
    {
        afterEach(async () => {
            try
            {
                await SubprocessApp.terminateAll();
            }
            finally
            {
                await FixtureComposer.removeAll();
            }
        });
    }

    private killIfRunning(): void
    {
        if (this.childProcess.exitCode !== null || this.childProcess.signalCode !== null)
        {
            return;
        }

        try
        {
            // Last resort by design: a test that reaches teardown with a live
            // child has already made its assertions, and no signal handler may
            // be allowed to keep the process alive any longer.
            this.signal("SIGKILL");
        }
        catch (killError)
        {
            const errorCode = (killError as { readonly code?: string }).code;

            // The app can exit between the liveness check above and the kill;
            // that race is expected. Anything else is a real teardown fault
            // and must not be swallowed.
            if (errorCode !== "ESRCH")
            {
                throw killError;
            }
        }

        // Direct-pid fallback: a group kill can report ESRCH while the child
        // still lives (if `detached` did not take effect, the child is not
        // its own group leader and the group id resolves to nothing).
        // SIGKILL is uncatchable, so a live child cannot survive both; on a
        // child that just exited this is a harmless no-op.
        this.childProcess.kill("SIGKILL");
    }

    /**
     * Wait for the child to exit AND both output pipes to drain, bounded by
     * `timeoutMs`. On expiry, throws a diagnostic naming the surviving pid
     * and everything captured so far — never a silent hang.
     */
    private async awaitExitAndDrainedOutput(timeoutMs: number, waitDescription: string): Promise<void>
    {
        // fulfilledWithin: a rejection from the exit/pump promises would
        // propagate — only fulfilment counts as a settled wait here, and
        // none of them reject in normal teardown.
        const settledInTime = await PromiseSettlement.fulfilledWithin(
            Promise.all([this.childProcess.exited, ...this.outputPumps]),
            timeoutMs
        );

        if (settledInTime === false)
        {
            throw new Error(
                `Timed out ${waitDescription}: pid ${this.childProcess.pid} had not exited ` +
                `(with its output drained) within ${timeoutMs}ms.\n` +
                `--- stdout ---\n${this.capturedStandardOutput}\n` +
                `--- stderr ---\n${this.capturedStandardError}`
            );
        }
    }

    private async awaitReadiness(readiness: SubprocessReadiness, readyTimeoutMs: number): Promise<void>
    {
        switch (readiness.kind)
        {
            case "http-server":
                await this.awaitServerAddress(readyTimeoutMs, () => this.addressInServerLine(), "a bound HTTP server");
                return;

            case "status-file":
                await this.awaitServerAddress(readyTimeoutMs, () => this.addressInStatusFile(), "a server status file naming it");
                return;

            case "output":
                await this.awaitOutputReady(readiness.fragment, readyTimeoutMs);
                return;

            case "spawned":
                return;

            default:
            {
                const unhandledReadiness: never = readiness;

                throw new Error(`SubprocessApp has no readiness '${JSON.stringify(unhandledReadiness)}'.`);
            }
        }
    }

    /**
     * Waits until `readAddress` finds the address the app serves on in
     * its output, and keeps it as `baseUrl`. `awaitedReport` names what
     * is waited for, in the message of a start that fails.
     */
    private async awaitServerAddress(
        readyTimeoutMs: number,
        readAddress: () => string | null,
        awaitedReport: string
    ): Promise<void>
    {
        const deadline = performance.now() + readyTimeoutMs;

        while (performance.now() < deadline)
        {
            if (this.keepsAddressFrom(readAddress))
            {
                return;
            }

            if (this.hasExited())
            {
                await this.drainOutputOfExitedChild();

                // A server that exits once it has started is reported as
                // serving, and a later request finds it gone.
                if (this.keepsAddressFrom(readAddress))
                {
                    return;
                }

                throw new Error(this.describeStartFailure("exited before it started serving", readyTimeoutMs));
            }

            await Bun.sleep(SubprocessApp.READY_POLL_INTERVAL_MS);
        }

        throw new Error(this.describeStartFailure(`never reported ${awaitedReport}`, readyTimeoutMs));
    }

    /** Whether `readAddress` found the served address, which is then kept as `baseUrl`. */
    private keepsAddressFrom(readAddress: () => string | null): boolean
    {
        const address = readAddress();

        if (address === null)
        {
            return false;
        }

        this.servedBaseUrl = address;

        return true;
    }

    private async awaitOutputReady(fragment: string, readyTimeoutMs: number): Promise<void>
    {
        const deadline = performance.now() + readyTimeoutMs;

        while (performance.now() < deadline)
        {
            if (this.capturedStandardOutput.includes(fragment))
            {
                return;
            }

            if (this.hasExited())
            {
                await this.drainOutputOfExitedChild();

                if (this.capturedStandardOutput.includes(fragment))
                {
                    return;
                }

                throw new Error(
                    this.describeStartFailure(`exited before it wrote ${JSON.stringify(fragment)}`, readyTimeoutMs)
                );
            }

            await Bun.sleep(SubprocessApp.READY_POLL_INTERVAL_MS);
        }

        throw new Error(this.describeStartFailure(`never wrote ${JSON.stringify(fragment)}`, readyTimeoutMs));
    }

    /** The address the server's "HTTP server started on" line names, or `null` before that line has ended. */
    private addressInServerLine(): string | null
    {
        const readyMatch = SubprocessApp.SERVER_READY_PATTERN.exec(this.capturedStandardOutput);

        return readyMatch === null ? null : `http://${readyMatch[1]}:${readyMatch[2]}`;
    }

    /**
     * The address the app's server status file names, as a client opens
     * it, or `null` while there is no valid file naming this process: a
     * file an earlier run left names another process, and is not taken.
     */
    private addressInStatusFile(): string | null
    {
        const snapshot = new ServerStatusFile(this.applicationRootPath).read();

        if (snapshot === null || snapshot.pid !== this.childProcess.pid)
        {
            return null;
        }

        return new URL(ReachableServerUrl.of(snapshot.url)).origin;
    }

    private hasExited(): boolean
    {
        return this.childProcess.exitCode !== null || this.childProcess.signalCode !== null;
    }

    /**
     * Waits, bounded, for the output pipes of a child that has exited to
     * drain, so a line it wrote just before exiting has been read before
     * the output is judged: the exit is seen as soon as it happens, while
     * the pipes can still hold what the child wrote last. Past the bound
     * the output is judged as read so far.
     */
    private async drainOutputOfExitedChild(): Promise<void>
    {
        await PromiseSettlement.fulfilledWithin(Promise.all(this.outputPumps), SubprocessApp.EXITED_OUTPUT_DRAIN_TIMEOUT_MS);
    }

    private describeStartFailure(reason: string, readyTimeoutMs: number): string
    {
        return (
            `The spawned fixture app ${reason} within ${readyTimeoutMs}ms.\n` +
            `--- stdout ---\n${this.capturedStandardOutput}\n` +
            `--- stderr ---\n${this.capturedStandardError}`
        );
    }

    private describeOutputWaitFailure(fragment: string, reason: string): string
    {
        return (
            `Waited for the app's stdout to contain ${JSON.stringify(fragment)}, but ${reason}.\n` +
            `--- stdout ---\n${this.capturedStandardOutput}\n` +
            `--- stderr ---\n${this.capturedStandardError}`
        );
    }

    private async pumpStandardOutput(stream: ReadableStream<Uint8Array>): Promise<void>
    {
        for await (const decodedChunk of SubprocessApp.decodeStreamAsText(stream))
        {
            this.capturedStandardOutput += decodedChunk;
        }
    }

    private async pumpStandardError(stream: ReadableStream<Uint8Array>): Promise<void>
    {
        for await (const decodedChunk of SubprocessApp.decodeStreamAsText(stream))
        {
            this.capturedStandardError += decodedChunk;
        }
    }

    private static async *decodeStreamAsText(stream: ReadableStream<Uint8Array>): AsyncGenerator<string>
    {
        // Non-fatal on purpose: a child killed mid-write can leave a partial
        // UTF-8 sequence, and losing the diagnostics to a decode throw would
        // be worse than one replacement character in captured test output.
        const decoder = new TextDecoder("utf-8");

        for await (const chunk of stream)
        {
            yield decoder.decode(chunk, { stream: true });
        }

        yield decoder.decode();
    }

    /**
     * The minimal environment a spawned fixture needs to run `bun` at all —
     * deliberately NOT the runner's full environment. The spawn is hermetic
     * by construction: an ambient `APP_ENV` or `LOG_LEVEL` in a developer's
     * shell (or CI) can never change what a fixture boots. Only the
     * fixture's own `env.schema.ts` defaults and the caller's explicit
     * `options.env` overrides decide that.
     */
    private static minimalSpawnEnvironment(): Record<string, string>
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

        return spawnEnvironment;
    }
}
