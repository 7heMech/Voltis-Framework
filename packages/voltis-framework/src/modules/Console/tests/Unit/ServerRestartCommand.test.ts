import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { ServerRestartCommand } from "@voltis/modules/Console/Commands/ServerRestartCommand";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import type { StopReport } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";

/**
 * `voltis server:restart` driven directly through `handle()` on the
 * bootless tier: a fake-stream ConsoleIo, a CommandContext whose
 * basePath points at a temp app dir, and a hand-built Input — the
 * KeyGenerateCommand harness shape.
 *
 * Command-layer scope only: input validation ordering and the
 * stop-half → start-half sequencing that the command owns. Live
 * stop/kill and launch behaviour belongs to the engine tests — nothing
 * here may spawn or signal a real server.
 */
type CommandHarness = {
    readonly execute: () => Promise<number>;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createServerRestartHarness(
    basePath: string,
    flags?: { readonly entry?: string; readonly dist?: boolean; readonly timeout?: string }
): CommandHarness
{
    const captured = CapturedConsoleStreams.create();

    // Non-TTY captured streams force interactive === false and plain
    // (ANSI-free) output — message assertions match raw text.
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );

    const input = new Input({
        signature: ServerRestartCommand.signature,
        values: { entry: flags?.entry, dist: flags?.dist ?? false, timeout: flags?.timeout },
    });

    const context = new CommandContext({
        commandName: "server:restart",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new ServerRestartCommand();

    // Mirrors ConsoleCommandInvoker.bindConsoleContext — the invoker
    // assigns the protected io/context fields through a structural cast.
    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };
    consoleFields.context = context;
    consoleFields.io = io;

    return {
        execute: () => command.handle(input),
        stdout: () => captured.stdout(),
        stderr: () => captured.stderr(),
    };
}

async function expectRejection<ErrorType extends Error>(
    run: () => Promise<unknown>,
    errorClass: abstract new (...constructorArguments: never[]) => ErrorType
): Promise<ErrorType>
{
    try
    {
        await run();
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(errorClass);

        return error as ErrorType;
    }

    throw new Error("Expected the command to throw, but it completed without throwing.");
}

function expectThrow<ErrorType extends Error>(
    run: () => void,
    errorClass: abstract new (...constructorArguments: never[]) => ErrorType
): ErrorType
{
    try
    {
        run();
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(errorClass);

        return error as ErrorType;
    }

    throw new Error("Expected the call to throw, but it completed without throwing.");
}

type RenderStopOutcomeHarness = {
    readonly renderStopOutcome: (report: StopReport) => void;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

/**
 * Binds a command exactly as `createServerRestartHarness` does, then
 * exposes the private `renderStopOutcome` through the same structural
 * cast the harness already uses for io/context binding.
 *
 * Why a private call: the command constructs its DetachedServerStopper
 * internally, so the abort and warn branches can only be reached
 * end-to-end by live processes surviving real signals — engine-tier
 * territory. The stop outcomes themselves are pinned by the stopper's
 * own tests; these cases pin restart's OWN rendering and abort
 * contract for each report shape.
 */
function createRenderStopOutcomeHarness(basePath: string): RenderStopOutcomeHarness
{
    const captured = CapturedConsoleStreams.create();

    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );

    const input = new Input({
        signature: ServerRestartCommand.signature,
        values: { entry: undefined, dist: false, timeout: undefined },
    });

    const context = new CommandContext({
        commandName: "server:restart",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new ServerRestartCommand();

    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };
    consoleFields.context = context;
    consoleFields.io = io;

    const renderer = command as unknown as { renderStopOutcome(report: StopReport): void };

    return {
        renderStopOutcome: (report: StopReport) => renderer.renderStopOutcome(report),
        stdout: () => captured.stdout(),
        stderr: () => captured.stderr(),
    };
}

let appRootPath: string;

beforeEach(async () => {
    appRootPath = await mkdtemp(joinPath(tmpdir(), "voltis-server-restart-"));
});

afterEach(async () => {
    await rm(appRootPath, { recursive: true, force: true });
});

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/** The two markers `assertVoltisAppRoot` requires: package.json + bootstrap/App.ts. */
async function makeVoltisAppRoot(): Promise<void>
{
    await writeFixtureFile(joinPath(appRootPath, "package.json"), `{ "name": "fixture-app" }\n`);
    await writeFixtureFile(joinPath(appRootPath, "bootstrap", "App.ts"), "export {};\n");
}

function pidFilePath(): string
{
    return joinPath(appRootPath, "storage", "framework", "server.pid");
}

function captureLogPath(): string
{
    return joinPath(appRootPath, "storage", "logs", "server-console.log");
}

describe("ServerRestartCommand", () => {
    describe("handle — stop half then start half when nothing is running", () => {
        test("renders 'starting fresh' first, then the start half spawns the entry and reports its boot failure with exit code 1 — pinning the stop-then-start sequence", async () => {
            await makeVoltisAppRoot();

            // An entry that exits at once: the stop half concludes
            // not-running, and the start half spawns it and reports the
            // exit as a failed boot — no server ever binds.
            await writeFixtureFile(joinPath(appRootPath, "quick-exit.ts"), "process.exit(3);\n");
            const harness = createServerRestartHarness(appRootPath, { entry: "quick-exit.ts" });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stdout()).toContain("Server was not running — starting fresh.");
            expect(harness.stdout()).toContain("Starting detached server from 'quick-exit.ts'");
            expect(harness.stderr()).toContain("The server exited during boot (exit code 3) — nothing is left running.");

            // The stop half's conclusion prints before the start half
            // begins — the sequence, not just the two lines.
            const freshIndex = harness.stdout().indexOf("starting fresh");
            const startingIndex = harness.stdout().indexOf("Starting detached server");
            expect(freshIndex).toBeGreaterThanOrEqual(0);
            expect(startingIndex).toBeGreaterThan(freshIndex);
        });
    });

    describe("handle — a missing entry file with a live instance recorded", () => {
        test("refuses before the stop half with the start command's entry-missing error, exit code 1, and leaves the live pid file untouched", async () => {
            // Regression pin: the entry file's existence is judged BEFORE
            // the stop half, so a restart can never stop a healthy server
            // it then cannot start. The recorded pid is this very test
            // process — a regression that reached the stop half would
            // SIGTERM the suite itself and abort the run loudly.
            await makeVoltisAppRoot();
            const recordedPidLine = `${process.pid}\n`;
            await writeFixtureFile(pidFilePath(), recordedPidLine);

            const harness = createServerRestartHarness(appRootPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(`Entry file not found at '${joinPath(appRootPath, "main.ts")}'.`);
            expect(await readFile(pidFilePath(), "utf-8")).toBe(recordedPidLine);
            expect(harness.stdout().includes("starting fresh")).toBe(false);
            expect(harness.stdout().includes("Stopped pid")).toBe(false);
            expect(harness.stdout().includes("Starting detached server")).toBe(false);
            expect(existsSync(captureLogPath())).toBe(false);
        });

        test("refuses a missing --dist bundle the same way, pointing at the build command", async () => {
            await makeVoltisAppRoot();
            const recordedPidLine = `${process.pid}\n`;
            await writeFixtureFile(pidFilePath(), recordedPidLine);

            const harness = createServerRestartHarness(appRootPath, { dist: true });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(`The compiled bundle was not found at '${joinPath(appRootPath, "dist", "main.compiled.js")}'.`);
            expect(harness.stdout() + harness.stderr()).toContain("bun voltis build");
            expect(await readFile(pidFilePath(), "utf-8")).toBe(recordedPidLine);
            expect(harness.stdout().includes("Starting detached server")).toBe(false);
        });
    });

    describe("handle — contradictory --entry/--dist with a live instance recorded", () => {
        test("fails as invalid input (exit code 2) and the live pid file is untouched — the stop half never ran", async () => {
            // Regression pin: entry flags validate BEFORE the stop half,
            // so contradictory input can never stop a healthy server and
            // then refuse to start a new one.
            await makeVoltisAppRoot();

            // Both candidate entries exist, so the flag contradiction is
            // the only possible reason to refuse.
            await writeFixtureFile(joinPath(appRootPath, "custom-entry.ts"), "export {};\n");
            await writeFixtureFile(joinPath(appRootPath, "dist", "main.compiled.js"), "// bundle\n");

            // The recorded pid is this very test process — guaranteed
            // alive with no real server involved. A sequencing
            // regression that reached the stop half would SIGTERM the
            // suite itself and abort the run loudly, never pass silently.
            const recordedPidLine = `${process.pid}\n`;
            await writeFixtureFile(pidFilePath(), recordedPidLine);

            const harness = createServerRestartHarness(appRootPath, { entry: "custom-entry.ts", dist: true });

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Invalid);
            expect(failure.message).toBe("Pass either --entry or --dist, not both.");

            // The healthy instance's lock is byte-identical afterwards.
            expect(await readFile(pidFilePath(), "utf-8")).toBe(recordedPidLine);

            // Neither half rendered anything: no stop-half narrative,
            // no start-half banner.
            expect(harness.stdout().includes("starting fresh")).toBe(false);
            expect(harness.stdout().includes("Stopped pid")).toBe(false);
            expect(harness.stdout().includes("Starting detached server")).toBe(false);
        });
    });

    describe("handle — --timeout validation", () => {
        test("'abc' is refused as invalid input (exit code 2) with the positive-integer message quoting the raw value", async () => {
            await makeVoltisAppRoot();
            const harness = createServerRestartHarness(appRootPath, { timeout: "abc" });

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Invalid);
            expect(failure.message).toContain("--timeout must be a positive integer of milliseconds");
            expect(failure.message).toContain("got 'abc'");
        });
    });

    describe("renderStopOutcome — restart's rendering and abort contract per stop-report shape", () => {
        test("a 'kill-skipped-uncorroborated' report aborts the restart with exit code 1, naming the pid, the SIGTERM survival, and the withheld SIGKILL", () => {
            const harness = createRenderStopOutcomeHarness(appRootPath);

            const failure = expectThrow(
                () => harness.renderStopOutcome({ outcome: "kill-skipped-uncorroborated", pid: 43210, waitedMs: 35000 }),
                CommandFailedError
            );

            expect(failure.exitCode).toBe(1);
            expect(failure.message).toContain("Restart aborted");
            expect(failure.message).toContain("survived SIGTERM");
            expect(failure.message).toContain("SIGKILL was withheld");
            expect(failure.message).toContain("pid 43210");
            expect(failure.message).toContain("35000ms");
        });

        test("a 'still-running' report aborts the restart with exit code 1 — the message says the server survived even SIGKILL and points at 'ps -p <pid>'", () => {
            const harness = createRenderStopOutcomeHarness(appRootPath);

            const failure = expectThrow(
                () => harness.renderStopOutcome({ outcome: "still-running", pid: 43211, waitedMs: 37000 }),
                CommandFailedError
            );

            expect(failure.exitCode).toBe(1);
            expect(failure.message).toContain("Restart aborted");
            expect(failure.message).toContain("survived even SIGKILL");
            expect(failure.message).toContain("'ps -p 43211'");
        });

        test("an 'unsignallable' report aborts with exit code 1 and the reason passed through sanitise — a raw ANSI escape in the reason reaches neither the message nor the streams", () => {
            const harness = createRenderStopOutcomeHarness(appRootPath);

            // The ESC introducer is written as an escape sequence so the
            // file stays plain-text; the charCodeAt pin guards the byte
            // against silent drift. sanitise strips the introducer and
            // leaves the sequence remainder visible as plain text.
            const reasonWithAnsiEscape = "operation not permitted \u001B[31m(EPERM)";
            expect(reasonWithAnsiEscape.charCodeAt(24)).toBe(0x1B);

            const failure = expectThrow(
                () => harness.renderStopOutcome({ outcome: "unsignallable", pid: 43212, reason: reasonWithAnsiEscape }),
                CommandFailedError
            );

            expect(failure.exitCode).toBe(1);
            expect(failure.message).toContain("Restart aborted");
            expect(failure.message).toContain("cannot signal");
            expect(failure.message).toContain("pid 43212");

            // The reason text survives; the U+001B introducer does not.
            expect(failure.message).toContain("operation not permitted [31m(EPERM)");
            expect(failure.message.includes("\u001B")).toBe(false);

            // The abort renders nothing itself — the message travels on
            // the thrown error — so the raw escape cannot reach either
            // captured stream from this call.
            expect(harness.stdout()).toBe("");
            expect(harness.stderr()).toBe("");
        });

        test("a forced 'stopped' report warns that the old instance was force-killed and returns without aborting — this call attempts no start", () => {
            const harness = createRenderStopOutcomeHarness(appRootPath);

            harness.renderStopOutcome({ outcome: "stopped", pid: 43213, forced: true, waitedMs: 31000 });

            expect(harness.stderr()).toContain("force-killed after 31000ms");
            expect(harness.stderr()).toContain("pid 43213");

            // The forced branch returns before the graceful success line,
            // and the follow-on "Starting detached server..." info line
            // lives in handle(), not here — stdout stays empty.
            expect(harness.stdout()).toBe("");
        });

        test("a graceful 'stopped' report renders the success line with the pid and wait duration — the force-kill warning does not fire", () => {
            const harness = createRenderStopOutcomeHarness(appRootPath);

            harness.renderStopOutcome({ outcome: "stopped", pid: 43214, forced: false, waitedMs: 1200 });

            expect(harness.stdout()).toContain("Stopped pid 43214 (1200ms).");
            expect(harness.stderr()).toBe("");
        });

        test("a 'not-running' report renders the 'starting fresh' comment on stdout and nothing on stderr", () => {
            const harness = createRenderStopOutcomeHarness(appRootPath);

            harness.renderStopOutcome({ outcome: "not-running", cleanedStaleFiles: false });

            expect(harness.stdout()).toContain("Server was not running — starting fresh.");
            expect(harness.stderr()).toBe("");
        });
    });
});
