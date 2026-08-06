import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { ServerStopCommand } from "@voltis/modules/Console/Commands/ServerStopCommand";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import type { StopReport } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

/**
 * `voltis server:stop` driven directly through `handle()` on the
 * bootless tier: a fake-stream ConsoleIo, a CommandContext whose
 * basePath points at a temp app dir, and a hand-built Input — the
 * KeyGenerateCommand harness shape.
 *
 * Command-layer scope only: `--timeout` validation, the idempotent
 * not-running outcomes, the stale-file sweep, and the exit-code and
 * wording contract of `renderStopReport` for every report shape. No
 * test here records a live pid, so no path can ever signal a real
 * process — live SIGTERM/SIGKILL behaviour belongs to the engine tests.
 */
type CapturedStreams = {
    readonly streams: ConsoleIoStreams;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createCapturedStreams(): CapturedStreams
{
    let stdoutText = "";
    let stderrText = "";

    const stdoutStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stdoutText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const stderrStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stderrText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return {
        streams: { stdout: stdoutStream, stderr: stderrStream },
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

type CommandHarness = {
    readonly execute: () => Promise<number>;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createServerStopHarness(
    basePath: string,
    flags?: { readonly timeout?: string }
): CommandHarness
{
    const captured = createCapturedStreams();

    // Non-TTY captured streams force interactive === false and plain
    // (ANSI-free) output — message assertions match raw text.
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );

    const input = new Input({
        signature: ServerStopCommand.signature,
        values: { timeout: flags?.timeout },
    });

    const context = new CommandContext({
        commandName: "server:stop",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new ServerStopCommand();

    // Mirrors ConsoleCommandInvoker.bindConsoleContext — the invoker
    // assigns the protected io/context fields through a structural cast.
    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };
    consoleFields.context = context;
    consoleFields.io = io;

    return {
        execute: () => command.handle(input),
        stdout: captured.stdout,
        stderr: captured.stderr,
    };
}

type RenderStopReportHarness = {
    readonly renderStopReport: (report: StopReport) => number;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

/**
 * Binds a command exactly as `createServerStopHarness` does, then
 * exposes the private `renderStopReport` through the same structural
 * cast the harness already uses for io/context binding — the shape
 * `ServerRestartCommand.test.ts` established for `renderStopOutcome`.
 *
 * Why a private call: the command constructs its DetachedServerStopper
 * internally, so the signal-outcome arms can only be reached end-to-end
 * by live processes surviving real signals — engine-tier territory, and
 * this suite's contract is that no test may signal a real process. The
 * stop outcomes themselves are pinned by the stopper's own tests; these
 * cases pin the command's OWN exit codes and wording per report shape.
 */
function createRenderStopReportHarness(basePath: string): RenderStopReportHarness
{
    const captured = createCapturedStreams();

    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );

    const input = new Input({
        signature: ServerStopCommand.signature,
        values: { timeout: undefined },
    });

    const context = new CommandContext({
        commandName: "server:stop",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new ServerStopCommand();

    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };
    consoleFields.context = context;
    consoleFields.io = io;

    const renderer = command as unknown as { renderStopReport(report: StopReport): number };

    return {
        renderStopReport: (report: StopReport) => renderer.renderStopReport(report),
        stdout: captured.stdout,
        stderr: captured.stderr,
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

let appRootPath: string;

beforeEach(async () => {
    appRootPath = await mkdtemp(joinPath(tmpdir(), "voltis-server-stop-"));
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

function statusFilePath(): string
{
    return joinPath(appRootPath, "storage", "framework", "server.status.json");
}

/**
 * Every malformed `--timeout` must refuse identically: exit code 2 with
 * the positive-integer message quoting the offending raw value — the
 * path-unique signal that the validator, not the stop engine, refused.
 */
async function expectTimeoutRejection(rawTimeout: string): Promise<void>
{
    await makeVoltisAppRoot();
    const harness = createServerStopHarness(appRootPath, { timeout: rawTimeout });

    const failure = await expectRejection(harness.execute, CommandFailedError);

    expect(failure.exitCode).toBe(ExitCode.Invalid);
    expect(failure.message).toContain("--timeout must be a positive integer of milliseconds");
    expect(failure.message).toContain(`got '${rawTimeout}'`);
}

describe("ServerStopCommand", () => {
    describe("handle — nothing recorded", () => {
        test("with no instance files at all it succeeds with the plain not-running line — no stale-sweep wording", async () => {
            await makeVoltisAppRoot();
            const harness = createServerStopHarness(appRootPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("Server is not running.");

            // Pins the cleanedStaleFiles === false branch: nothing was
            // there, so nothing must claim to have been removed.
            expect(harness.stdout().includes("removed stale instance files")).toBe(false);
        });
    });

    describe("handle — stale instance files", () => {
        test("a malformed pid file plus an orphaned status file succeed with the stale-sweep line and both files are removed", async () => {
            await makeVoltisAppRoot();
            await writeFixtureFile(pidFilePath(), "not-a-pid\n");
            await writeFixtureFile(statusFilePath(), "{ this is not json\n");
            const harness = createServerStopHarness(appRootPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("Server is not running — removed stale instance files.");
            expect(existsSync(pidFilePath())).toBe(false);
            expect(existsSync(statusFilePath())).toBe(false);
        });

        test("an orphaned status file with no pid file at all is still swept — stale-sweep line, file gone", async () => {
            await makeVoltisAppRoot();
            await writeFixtureFile(statusFilePath(), `{ "pid": "orphaned garbage" }\n`);
            const harness = createServerStopHarness(appRootPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("Server is not running — removed stale instance files.");
            expect(existsSync(statusFilePath())).toBe(false);
        });
    });

    describe("handle — --timeout validation", () => {
        test("'abc' (non-numeric) is refused as invalid input with the positive-integer message", async () => {
            await expectTimeoutRejection("abc");
        });

        test("'-5' (negative) is refused as invalid input with the positive-integer message", async () => {
            await expectTimeoutRejection("-5");
        });

        test("'0' (zero is not a positive wait) is refused as invalid input with the positive-integer message", async () => {
            await expectTimeoutRejection("0");
        });

        test("'1.5' (fractional milliseconds) is refused as invalid input with the positive-integer message", async () => {
            await expectTimeoutRejection("1.5");
        });

        test("'1e21' (an integer beyond safe-integer precision) is refused as invalid input with the positive-integer message", async () => {
            // Number.isInteger(1e21) is true — only the safe-integer
            // floor rejects it. This case pins that floor.
            await expectTimeoutRejection("1e21");
        });
    });

    describe("handle — valid --timeout with nothing running", () => {
        test("a well-formed timeout still succeeds idempotently when no server is recorded", async () => {
            await makeVoltisAppRoot();
            const harness = createServerStopHarness(appRootPath, { timeout: "5000" });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("Server is not running.");
        });
    });

    describe("renderStopReport — the command's exit code and wording per stop-report shape", () => {
        test("a graceful 'stopped' report returns exit 0 and renders the success line with pid and wait duration — the force-kill warning does not fire", () => {
            const harness = createRenderStopReportHarness(appRootPath);

            const exitCode = harness.renderStopReport({ outcome: "stopped", pid: 43214, forced: false, waitedMs: 151 });

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("Server stopped — pid 43214, 151ms.");
            expect(harness.stderr()).toBe("");
        });

        test("a forced 'stopped' report returns exit 0 with the forced success line on stdout and the force-kill warning, naming pid and wait, on stderr", () => {
            const harness = createRenderStopReportHarness(appRootPath);

            const exitCode = harness.renderStopReport({ outcome: "stopped", pid: 43213, forced: true, waitedMs: 31000 });

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toContain("Server stopped (forced).");
            expect(harness.stderr()).toContain("force-killed after 31000ms");
            expect(harness.stderr()).toContain("pid 43213");

            // The forced arm must not also render the graceful line —
            // the two success messages are mutually exclusive.
            expect(harness.stdout().includes("Server stopped — pid")).toBe(false);
        });

        test("a 'kill-skipped-uncorroborated' report returns exit 1, says SIGKILL was not sent, and prints the manual 'kill -9 <pid>' hint", () => {
            const harness = createRenderStopReportHarness(appRootPath);

            const exitCode = harness.renderStopReport({ outcome: "kill-skipped-uncorroborated", pid: 43210, waitedMs: 35000 });

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("survived SIGTERM for 35000ms");
            expect(harness.stderr()).toContain("SIGKILL was not sent");
            expect(harness.stderr()).toContain("pid 43210");

            // The escape hatch is the arm's operationally critical
            // output: the exact command an operator should run when
            // they are certain the pid really is the server.
            expect(harness.stdout()).toContain("kill -9 43210");
            expect(harness.stdout()).toContain("If you are certain it is the server");
        });

        test("a 'still-running' report returns exit 1 — the message says the server survived SIGKILL and points at 'ps -p <pid>'", () => {
            const harness = createRenderStopReportHarness(appRootPath);

            const exitCode = harness.renderStopReport({ outcome: "still-running", pid: 43211, waitedMs: 37000 });

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("survived SIGKILL after 37000ms");
            expect(harness.stderr()).toContain("'ps -p 43211'");
        });

        test("an 'unsignallable' report returns exit 1 with the reason passed through sanitise — a raw ANSI escape in the reason reaches neither stream", () => {
            const harness = createRenderStopReportHarness(appRootPath);

            // The ESC introducer is written as an escape sequence so the
            // file stays plain-text; the charCodeAt pin guards the byte
            // against silent drift. sanitise strips the introducer and
            // leaves the sequence remainder visible as plain text.
            const reasonWithAnsiEscape = "operation not permitted \u001B[31m(EPERM)";
            expect(reasonWithAnsiEscape.charCodeAt(24)).toBe(0x1B);

            const exitCode = harness.renderStopReport({ outcome: "unsignallable", pid: 43212, reason: reasonWithAnsiEscape });

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("Cannot signal pid 43212");
            expect(harness.stderr()).toContain("may belong to another user");

            // The reason text survives; the U+001B introducer does not.
            expect(harness.stderr()).toContain("operation not permitted [31m(EPERM)");
            expect(harness.stderr().includes("\u001B")).toBe(false);
            expect(harness.stdout().includes("\u001B")).toBe(false);
        });
    });
});
