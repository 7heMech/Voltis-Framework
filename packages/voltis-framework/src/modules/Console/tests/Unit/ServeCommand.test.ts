import { describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { ServeCommand } from "@voltis/modules/Console/Commands/ServeCommand";
import { Input } from "@voltis/modules/Console/Input/Input";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ShutdownConsoleReporter } from "@voltis/modules/Console/Rendering/ShutdownConsoleReporter";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import type { BootCheckReport } from "@voltis/modules/Database/Types/BootCheckReport";
import type { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import type { Application } from "@voltis/modules/System/Application";
import type { ShutdownObserver } from "@voltis/modules/System/Shutdown/ShutdownObserver";

/**
 * `ServeCommand`'s observable wiring: the shutdown progress reporter it
 * attaches, and the startup box it renders.
 *
 * The reporter half matters because `ServeCommand` is the ONLY place in the
 * framework that attaches the shutdown progress reporter, so nothing else can
 * pin this wiring: delete the `onShutdownProgress(...)` line and every
 * reporter unit test still passes while a real `voltis serve` silently loses
 * its entire shutdown output.
 *
 * The ordering assertion carries equal weight. `Application.run()` installs the
 * SIGTERM / SIGINT handlers, so a signal can start a shutdown the instant it
 * returns — and `onShutdownProgress` THROWS once a shutdown is in flight.
 * Attaching after `run()` would therefore be a latent race that a happy-path
 * test would never surface.
 *
 * The startup-box half pins rendering (foreground yes, --detached no) and the
 * sanitise boundary: every box value that originates outside the process —
 * serverUrl (← APP_HOSTNAME), environment (← APP_ENV), the Database rows —
 * passes through `io.sanitise` at the render site.
 */

type RecordedApplicationCall = "onShutdownProgress" | "run";

type ServeCommandProbe = {
    readonly command: ServeCommand;
    readonly attachedObservers: readonly ShutdownObserver[];
    readonly callOrder: readonly RecordedApplicationCall[];
    readonly io: ConsoleIo;
    readonly stdout: () => string;
};

function createDiscardingStream(collect: (chunk: string) => void): NodeJS.WriteStream
{
    return {
        write: function (chunk: string): boolean
        {
            collect(chunk);
            return true;
        },
    } as unknown as NodeJS.WriteStream;
}

/**
 * The externally-sourced strings the startup box renders — overridable
 * per test so the sanitise boundary can be probed with hostile values.
 */
type StartupBoxSources = {
    readonly serverUrl?: string;
    readonly environment?: string;

    /** What the Database rows are rendered from; defaults to a database nobody configured. */
    readonly bootCheckReport?: BootCheckReport;

    /** The default queue connection's name, which comes from config. */
    readonly queueConnectionName?: string;
};

/**
 * A stand-in `Application` exposing only what `ServeCommand.handle()` touches,
 * recording the order in which it is touched. `serverUrl` and `config` are
 * read for the startup box, and `container.resolve` hands back one stub
 * standing in for the `DatabaseManager` behind the box's Database line and
 * the shutdown narrative's drain-report source, and for the `QueueManager`
 * behind its Queue line; `run()` binds nothing here.
 */
function createRecordingApplication(
    attachedObservers: ShutdownObserver[],
    callOrder: RecordedApplicationCall[],
    boxSources: StartupBoxSources = {}
): Application
{
    return {
        onShutdownProgress: function (observer: ShutdownObserver): unknown
        {
            callOrder.push("onShutdownProgress");
            attachedObservers.push(observer);
            return this;
        },
        run: function (): void
        {
            callOrder.push("run");
        },
        serverUrl: boxSources.serverUrl ?? "http://127.0.0.1:3000/",
        config: function (): string
        {
            return boxSources.environment ?? "test";
        },
        container: {
            resolve: async function (): Promise<unknown>
            {
                return {
                    bootCheckReport: function (): BootCheckReport
                    {
                        return boxSources.bootCheckReport ?? { kind: "not-configured" };
                    },
                    shutdownReport: function (): null
                    {
                        return null;
                    },
                    defaultConnection: function (): { readonly connectionName: string; readonly driverName: string }
                    {
                        return { connectionName: boxSources.queueConnectionName ?? "sync", driverName: "sync" };
                    },
                };
            },
        },
    } as unknown as Application;
}

/**
 * Bind a command to its io and context exactly as `ConsoleCommandInvoker`
 * does at dispatch time — the fields are protected, and the invoker itself
 * assigns them through the same cast, so this mirrors production wiring
 * rather than inventing a test-only entry point.
 */
function bindCommandForDispatch(command: ServeCommand, context: CommandContext): void
{
    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };

    consoleFields.context = context;
    consoleFields.io = context.io;
}

function createServeCommandProbe(boxSources: StartupBoxSources = {}): ServeCommandProbe
{
    let stdoutText = "";

    const streams: ConsoleIoStreams = {
        stdout: createDiscardingStream((chunk) => { stdoutText += chunk; }),
        stderr: createDiscardingStream(() => {}),
    };
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        streams
    );

    const attachedObservers: ShutdownObserver[] = [];
    const callOrder: RecordedApplicationCall[] = [];

    const context = new CommandContext({
        commandName: "serve",
        basePath: "/tmp",
        input: new Input({ signature: defineSignature("serve"), values: {} }),
        io: io,
        application: createRecordingApplication(attachedObservers, callOrder, boxSources),
        signalTrapRegistry: {
            trap: function (): void {},
            dispose: function (): void {},
        } as unknown as SignalTrapRegistry,
    });

    const command = new ServeCommand();
    bindCommandForDispatch(command, context);

    return {
        command: command,
        attachedObservers: attachedObservers,
        callOrder: callOrder,
        io: io,
        stdout: () => stdoutText,
    };
}

/** A parsed serve input, as the invoker would hand it to `handle()`. */
function serveInput(values: { readonly detached: boolean }): Input<typeof ServeCommand.signature>
{
    return new Input({ signature: ServeCommand.signature, values: values });
}

/**
 * `ServeCommand.handle()` never resolves by design — the server lives in the
 * event loop and the signal handlers own termination. Race it against a short
 * settle so the test observes the wiring it performs on the way in without
 * hanging on the promise that is meant to stay pending.
 */
async function runServeUntilItParks(
    probe: ServeCommandProbe,
    serveValues: { readonly detached: boolean } = { detached: false }
): Promise<void>
{
    const parked = Symbol("serve-still-running");
    const outcome = await Promise.race([
        probe.command.handle(serveInput(serveValues)),
        new Promise<symbol>((resolve) => { setTimeout(() => resolve(parked), 50); }),
    ]);

    expect(outcome).toBe(parked);
}

describe("ServeCommand — attaching the shutdown progress reporter", () => {
    test("attaches exactly one observer, and it is a ShutdownConsoleReporter", async () => {
        const probe = createServeCommandProbe();

        await runServeUntilItParks(probe);

        expect(probe.attachedObservers).toHaveLength(1);
        expect(probe.attachedObservers[0]).toBeInstanceOf(ShutdownConsoleReporter);
    });

    test("attaches the reporter BEFORE run() installs the signal handlers that can start a shutdown", async () => {
        // Regression guard for an ordering race rather than a stylistic
        // preference: `onShutdownProgress` throws once a shutdown has begun,
        // and `run()` is what makes a shutdown possible. Reversing these two
        // lines would only fail when a signal arrived in the window between
        // them — never in a normal run.
        const probe = createServeCommandProbe();

        await runServeUntilItParks(probe);

        expect(probe.callOrder).toEqual(["onShutdownProgress", "run"]);
    });

    test("builds the reporter over the command's own ConsoleIo, so shutdown output honours the invocation's verbosity", async () => {
        // The reporter must write through the same io the command was given —
        // constructing a fresh one would silently ignore --quiet / --no-ansi
        // and write to the real process streams instead of the command's.
        const probe = createServeCommandProbe();

        await runServeUntilItParks(probe);

        const attachedReporter = probe.attachedObservers[0];

        if (attachedReporter === undefined)
        {
            throw new Error("Expected serve to attach a shutdown observer.");
        }

        const stdoutBeforeAnnouncing = probe.stdout();
        attachedReporter.shutdownStarted();

        // The header reached THIS probe's captured stream, which only the
        // command's own io writes to.
        expect(probe.stdout().length).toBeGreaterThan(stdoutBeforeAnnouncing.length);
        expect(probe.stdout()).toContain("Shutting down");
    });

    test("a serve invocation with no booted application fails before wiring anything up", async () => {
        // The application-tier guard runs first, so a bootless invocation must
        // not leave a half-wired observer behind on its way out.
        const probe = createServeCommandProbe();
        const bootlessContext = new CommandContext({
            commandName: "serve",
            basePath: "/tmp",
            input: new Input({ signature: defineSignature("serve"), values: {} }),
            io: probe.io,
            application: null,
            signalTrapRegistry: {
                trap: function (): void {},
                dispose: function (): void {},
            } as unknown as SignalTrapRegistry,
        });

        const command = new ServeCommand();
        bindCommandForDispatch(command, bootlessContext);

        await expect(command.handle(serveInput({ detached: false }))).rejects.toThrow(/booted Voltis application/);
        expect(probe.attachedObservers).toHaveLength(0);
    });
});

describe("ServeCommand — the startup box and --detached", () => {
    test("a foreground serve renders the startup box — the rounded border and the Local row frame the operator's terminal", async () => {
        const probe = createServeCommandProbe();

        await runServeUntilItParks(probe, { detached: false });

        // "╭" is the box renderer's top-left corner and "Local" its first
        // label row — both exist only inside the startup box.
        expect(probe.stdout()).toContain("╭");
        expect(probe.stdout()).toContain("Local");
        expect(probe.stdout()).toContain("http://127.0.0.1:3000/");
    });

    test("a server listening on every address is shown in the Local row at 127.0.0.1, which a browser can open", async () => {
        const probe = createServeCommandProbe({ serverUrl: "http://0.0.0.0:3000/" });

        await runServeUntilItParks(probe, { detached: false });

        expect(probe.stdout()).toContain("http://127.0.0.1:3000/");
        expect(probe.stdout()).not.toContain("0.0.0.0");
    });

    test("the Local and Env rows sanitise their externally-sourced values — control bytes reach the terminal stripped, remainder intact", async () => {
        // serverUrl derives from APP_HOSTNAME and environment from
        // APP_ENV — user-writable state outside the process, exactly
        // like the Database rows beside them. The fixture pins its raw
        // ESC/BEL bytes so drift toward a harmless string cannot
        // silently hollow out the assertion.
        const escapeLadenServerUrl = "http://spoofed.internal\u001B[2J/";
        const escapeLadenEnvironment = "produc\u001B]0;pwned\u0007tion";

        expect(escapeLadenServerUrl.includes("\u001B")).toBe(true);
        expect(escapeLadenEnvironment.includes("\u0007")).toBe(true);

        const probe = createServeCommandProbe({
            serverUrl: escapeLadenServerUrl,
            environment: escapeLadenEnvironment,
        });

        await runServeUntilItParks(probe, { detached: false });

        // The io runs AnsiMode.Never, so ANY escape byte in the captured
        // stream could only have come from an unsanitised box value.
        expect(probe.stdout()).not.toContain("\u001B");
        expect(probe.stdout()).not.toContain("\u0007");

        // sanitise strips the control bytes and keeps the printable
        // remainder — the rows still carry their (defanged) content.
        expect(probe.stdout()).toContain("http://spoofed.internal[2J/");
        expect(probe.stdout()).toContain("produc]0;pwnedtion");
    });

    test("the Queue row names the default connection and its driver, so an operator can see whether jobs run inside requests", async () => {
        const probe = createServeCommandProbe();

        await runServeUntilItParks(probe, { detached: false });

        expect(probe.stdout()).toContain("Queue");
        expect(probe.stdout()).toContain("sync — sync driver");
    });

    test("the Queue row sanitises the connection's name, which comes from config", async () => {
        const probe = createServeCommandProbe({ queueConnectionName: "side\u001B[2Jjobs" });

        await runServeUntilItParks(probe, { detached: false });

        expect(probe.stdout()).not.toContain("\u001B");
        expect(probe.stdout()).toContain("side[2Jjobs — sync driver");
    });

    test("an unsupported server is rendered as its own Database row — the version, the verdict, and the server's own detail", async () => {
        // The floor aborts the boot under every mode, so this row is
        // what an operator reads on the way to that failure: the box is
        // rendered before the abort surfaces, and a row that said
        // "unreachable" would send them to check a network that is
        // perfectly fine.
        const probe = createServeCommandProbe({
            bootCheckReport: {
                kind: "checked",
                outcomes: [{
                    connectionName: "primary",
                    side: ConnectionSide.Write,
                    status: "unsupported",
                    serverVersion: "PostgreSQL 17.13",
                    serverVersionNum: 170013,
                    isEncrypted: false,
                    durationMs: 4,
                    failureDetail: "the server is PostgreSQL 17.13 (server_version_num 170013) — Voltis requires PostgreSQL 18 or later",
                }],
            },
        });

        await runServeUntilItParks(probe, { detached: false });

        expect(probe.stdout()).toContain("primary — PostgreSQL 17.13 — unsupported:");
        expect(probe.stdout()).toContain("Voltis requires PostgreSQL 18 or later");
    });

    test("the unsupported row sanitises the server's own text — a version banner is outside-the-process state like any other", async () => {
        const probe = createServeCommandProbe({
            bootCheckReport: {
                kind: "checked",
                outcomes: [{
                    connectionName: "primary",
                    side: ConnectionSide.Write,
                    status: "unsupported",
                    serverVersion: "PostgreSQL 17\u001B[2J.13",
                    serverVersionNum: 170013,
                    isEncrypted: false,
                    durationMs: 4,
                    failureDetail: "too old\u0007",
                }],
            },
        });

        await runServeUntilItParks(probe, { detached: false });

        expect(probe.stdout()).not.toContain("\u001B");
        expect(probe.stdout()).not.toContain("\u0007");
        expect(probe.stdout()).toContain("PostgreSQL 17[2J.13 — unsupported: too old");
    });

    test("--detached skips the startup box while the shutdown reporter stays attached", async () => {
        // A detached child's stdout is a capture file nobody watches, so
        // the box is pure noise there — but the reporter must remain: its
        // lines land in the capture file as the record of how the
        // instance shut down.
        const probe = createServeCommandProbe();

        await runServeUntilItParks(probe, { detached: true });

        expect(probe.stdout()).not.toContain("╭");
        expect(probe.stdout()).not.toContain("Local");

        expect(probe.attachedObservers).toHaveLength(1);
        expect(probe.attachedObservers[0]).toBeInstanceOf(ShutdownConsoleReporter);
    });
});
