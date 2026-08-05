import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { ServerStopCommand } from "@voltis/modules/Console/Commands/ServerStopCommand";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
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
 * not-running outcomes, and the stale-file sweep. No test here records
 * a live pid, so no path can ever signal a real process — live
 * SIGTERM/SIGKILL behaviour belongs to the engine tests.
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
});
