import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { ServerStartCommand } from "@voltis/modules/Console/Commands/ServerStartCommand";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

/**
 * `voltis server:start` driven directly through `handle()` on the
 * bootless tier: a fake-stream ConsoleIo, a CommandContext whose
 * basePath points at a temp app dir, and a hand-built Input — the
 * KeyGenerateCommand harness shape.
 *
 * Command-layer scope only: input validation, the app-root assertion,
 * and every refusal path that must conclude WITHOUT spawning anything.
 * Live launch/stop behaviour belongs to the engine tests — no test in
 * this file may leave a process behind, and each refusal asserts the
 * no-spawn fact directly (the capture log is created at spawn time, so
 * its absence proves the spawn path was never entered).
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

function createServerStartHarness(
    basePath: string,
    flags?: { readonly entry?: string; readonly dist?: boolean }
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
        signature: ServerStartCommand.signature,
        values: { entry: flags?.entry, dist: flags?.dist ?? false },
    });

    const context = new CommandContext({
        commandName: "server:start",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new ServerStartCommand();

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
    appRootPath = await mkdtemp(joinPath(tmpdir(), "voltis-server-start-"));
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

describe("ServerStartCommand", () => {
    describe("handle — app-root assertion", () => {
        test("a directory with a package.json but no bootstrap/App.ts is rejected as NotAVoltisAppRootError naming the path", async () => {
            await writeFixtureFile(joinPath(appRootPath, "package.json"), "{}\n");
            const harness = createServerStartHarness(appRootPath);

            const error = await expectRejection(harness.execute, NotAVoltisAppRootError);

            expect(error.message).toContain("does not look like a Voltis application root");
            expect(error.message).toContain(appRootPath);
        });
    });

    describe("handle — contradictory --entry/--dist", () => {
        test("passing both fails as invalid input (exit code 2) before anything is spawned — and the refusal comes from the flag contradiction, not a missing file", async () => {
            await makeVoltisAppRoot();

            // Both candidate entries exist, so the flag contradiction is
            // the only possible reason to refuse.
            await writeFixtureFile(joinPath(appRootPath, "custom-entry.ts"), "export {};\n");
            await writeFixtureFile(joinPath(appRootPath, "dist", "main.compiled.js"), "// bundle\n");

            const harness = createServerStartHarness(appRootPath, { entry: "custom-entry.ts", dist: true });

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Invalid);
            expect(failure.message).toBe("Pass either --entry or --dist, not both.");
            expect(existsSync(captureLogPath())).toBe(false);
        });
    });

    describe("handle — default entry missing", () => {
        test("a valid app root without main.ts returns 1 with 'Entry file not found' on stderr and spawns no process", async () => {
            await makeVoltisAppRoot();
            const harness = createServerStartHarness(appRootPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(`Entry file not found at '${joinPath(appRootPath, "main.ts")}'.`);

            // The launcher's pre-flight refused before the spawn path:
            // no capture log was opened, and no instance files appeared.
            expect(existsSync(captureLogPath())).toBe(false);
            expect(existsSync(pidFilePath())).toBe(false);
        });
    });

    describe("handle — --dist without a compiled bundle", () => {
        test("returns 1 with the compiled-bundle message naming dist/main.compiled.js and the 'bun voltis build' hint — never the plain entry-not-found line", async () => {
            await makeVoltisAppRoot();
            const harness = createServerStartHarness(appRootPath, { dist: true });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain("The compiled bundle was not found at");
            expect(harness.stderr()).toContain(joinPath(appRootPath, "dist", "main.compiled.js"));
            expect(harness.stdout()).toContain("bun voltis build");

            // Pins the dist-specific guidance branch: the generic
            // entry-missing wording must not render for --dist.
            expect(harness.stderr().includes("Entry file not found")).toBe(false);
            expect(existsSync(captureLogPath())).toBe(false);
        });
    });

    describe("handle — single-instance guard fast refusal", () => {
        test("a live recorded pid returns 1 with 'already running' naming the pid, spawns nothing, and leaves the pid file untouched", async () => {
            await makeVoltisAppRoot();

            // The entry exists (the guard check runs after the entry
            // pre-flight) but exits immediately if ever executed — so a
            // guard regression fails this test quickly instead of
            // hanging the suite on the readiness wait.
            await writeFixtureFile(joinPath(appRootPath, "main.ts"), "process.exit(7);\n");

            // This test process's own pid is guaranteed alive, so the
            // liveness cross-check passes without any real server.
            await writeFixtureFile(pidFilePath(), `${process.pid}\n`);

            const harness = createServerStartHarness(appRootPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                `A server is already running from this directory (pid ${process.pid}).`
            );
            expect(harness.stdout()).toContain("server:stop");

            // No spawn: the capture log is only ever created on the
            // spawn path.
            expect(existsSync(captureLogPath())).toBe(false);

            // A refusal must never sweep the live instance's lock.
            expect(await readFile(pidFilePath(), "utf-8")).toBe(`${process.pid}\n`);
        });
    });
});
