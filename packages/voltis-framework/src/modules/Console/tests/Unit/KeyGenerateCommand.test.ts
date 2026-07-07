import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { KeyGenerateCommand } from "@voltis/modules/Console/Commands/KeyGenerateCommand";
import { ApplicationKeyGenerator } from "@voltis/modules/Console/Env/ApplicationKeyGenerator";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { EnvFileMissingError } from "@voltis/modules/Console/Errors/EnvFileMissingError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { KeyManager } from "@voltis/modules/Encryption/KeyManager";

/**
 * `voltis key:generate` driven directly through `handle()` on the
 * bootless tier: a fake-stream ConsoleIo, a CommandContext whose
 * basePath points at a temp app dir, and a hand-built Input — mirroring
 * how the invoker wires a framework command, minus the kernel.
 *
 * The secrecy contract is the headline: key MATERIAL never reaches the
 * output unless --show is passed; the default path prints only the kid.
 */
const APP_KEY_PREFIX = "base64:";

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

function createKeyGenerateHarness(
    basePath: string,
    flags?: { readonly show?: boolean; readonly force?: boolean }
): CommandHarness
{
    const captured = createCapturedStreams();

    // Non-TTY captured streams force interactive === false — the
    // non-interactive branch is guaranteed, never environment-dependent.
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );

    const input = new Input({
        signature: KeyGenerateCommand.signature,
        values: { show: flags?.show ?? false, force: flags?.force ?? false },
    });

    const context = new CommandContext({
        commandName: "key:generate",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new KeyGenerateCommand();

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

let appDirectoryPath: string;

beforeEach(async () => {
    appDirectoryPath = await mkdtemp(joinPath(tmpdir(), "voltis-key-commands-"));
});

afterEach(async () => {
    await rm(appDirectoryPath, { recursive: true, force: true });
});

function envFilePath(): string
{
    return joinPath(appDirectoryPath, ".env");
}

async function writeEnvFile(contents: string): Promise<void>
{
    await writeFile(envFilePath(), contents, "utf-8");
}

async function readEnvFile(): Promise<string>
{
    return readFile(envFilePath(), "utf-8");
}

function extractAppKey(envContents: string): string
{
    const match = /^APP_KEY=(.*)$/m.exec(envContents);

    if (match === null)
    {
        throw new Error("Expected the .env contents to contain an APP_KEY line.");
    }

    return match[1] as string;
}

describe("KeyGenerateCommand", () => {
    describe("handle — fresh .env without APP_KEY", () => {
        test("writes a parseable APP_KEY, appends it without touching other lines, prints the kid, and never prints the key material", async () => {
            await writeEnvFile("APP_NAME=demo\n");
            const harness = createKeyGenerateHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);

            const savedContents = await readEnvFile();
            const writtenRaw = extractAppKey(savedContents);

            // The whole file is the untouched original plus the appended key.
            expect(savedContents).toBe(`APP_NAME=demo\nAPP_KEY=${writtenRaw}\n`);

            // The written value is a real key by the runtime's own parser.
            const parsedMaterial = KeyManager.parseAppKey(writtenRaw);

            expect(harness.stdout()).toContain("Application key set successfully.");
            expect(harness.stdout()).toContain(`kid: ${parsedMaterial.kid}`);

            // Secrecy: neither the raw value nor its base64 payload appears anywhere.
            const base64Portion = writtenRaw.slice(APP_KEY_PREFIX.length);
            expect(harness.stdout().includes(writtenRaw)).toBe(false);
            expect(harness.stdout().includes(base64Portion)).toBe(false);
            expect(harness.stderr().includes(base64Portion)).toBe(false);
        });

        test("an empty `APP_KEY=` line counts as unset — the key is written without needing --force", async () => {
            await writeEnvFile("APP_KEY=\nAPP_NAME=demo\n");
            const harness = createKeyGenerateHarness(appDirectoryPath);

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);

            const writtenRaw = extractAppKey(await readEnvFile());
            expect(writtenRaw.startsWith(APP_KEY_PREFIX)).toBe(true);
            expect(await readEnvFile()).toBe(`APP_KEY=${writtenRaw}\nAPP_NAME=demo\n`);
        });
    });

    describe("handle — --show", () => {
        test("prints the key material with the not-written disclaimer and works with no .env file at all", async () => {
            const harness = createKeyGenerateHarness(appDirectoryPath, { show: true });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);
            expect(harness.stdout()).toMatch(/base64:[A-Za-z0-9+/]{43}=/);
            expect(harness.stdout()).toContain("Not written to .env");
            expect(await Bun.file(envFilePath()).exists()).toBe(false);
        });
    });

    describe("handle — existing APP_KEY guard", () => {
        test("without --force in a non-interactive context it refuses via CommandFailedError (exit code 1) demanding --force, leaving the file byte-identical", async () => {
            const existingKey = ApplicationKeyGenerator.generate();
            const originalContents = `APP_NAME=demo\nAPP_KEY=${existingKey.raw}\n`;
            await writeEnvFile(originalContents);
            const harness = createKeyGenerateHarness(appDirectoryPath);

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Failure);
            expect(failure.message).toBe("APP_KEY is already set. Pass --force to overwrite it.");
            expect(await readEnvFile()).toBe(originalContents);
            expect(harness.stdout().includes("successfully")).toBe(false);
        });

        test("the guard sees an existing APP_KEY in a CRLF-authored .env — refusal, not a silent duplicate append", async () => {
            // Regression: before EnvFileEditor normalised CRLF endings on
            // open, a `APP_KEY=...\r\n` line was invisible to has(), so
            // this exact run bypassed the overwrite guard and appended a
            // duplicate APP_KEY line that dotenv's last-wins resolution
            // then silently activated.
            const existingKey = ApplicationKeyGenerator.generate();
            const originalContents = `APP_NAME=demo\r\nAPP_KEY=${existingKey.raw}\r\n`;
            await writeEnvFile(originalContents);
            const harness = createKeyGenerateHarness(appDirectoryPath);

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.message).toBe("APP_KEY is already set. Pass --force to overwrite it.");

            // The refusal path never saves, so the on-disk file is untouched
            // (still CRLF) and contains exactly one APP_KEY line.
            const savedContents = await readEnvFile();
            expect(savedContents).toBe(originalContents);
            expect(savedContents.match(/^APP_KEY=/gm)?.length).toBe(1);
        });

        test("--force on a CRLF-authored .env replaces the key in place and saves the file LF-normalised", async () => {
            const existingKey = ApplicationKeyGenerator.generate();
            await writeEnvFile(`# secrets\r\nAPP_NAME=demo\r\nAPP_KEY=${existingKey.raw}\r\n`);
            const harness = createKeyGenerateHarness(appDirectoryPath, { force: true });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);

            const savedContents = await readEnvFile();
            const writtenRaw = extractAppKey(savedContents);

            expect(savedContents).toBe(`# secrets\nAPP_NAME=demo\nAPP_KEY=${writtenRaw}\n`);
            expect(savedContents.includes(existingKey.raw)).toBe(false);
            expect(savedContents.match(/^APP_KEY=/gm)?.length).toBe(1);
        });

        test("--force overwrites the existing key in place, preserving every other line", async () => {
            const existingKey = ApplicationKeyGenerator.generate();
            await writeEnvFile(`# secrets\nAPP_NAME=demo\nAPP_KEY=${existingKey.raw}\n`);
            const harness = createKeyGenerateHarness(appDirectoryPath, { force: true });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);

            const savedContents = await readEnvFile();
            const writtenRaw = extractAppKey(savedContents);

            expect(writtenRaw).not.toBe(existingKey.raw);
            expect(savedContents).toBe(`# secrets\nAPP_NAME=demo\nAPP_KEY=${writtenRaw}\n`);
            expect(savedContents.includes(existingKey.raw)).toBe(false);
        });
    });

    describe("handle — missing .env", () => {
        test("without --show a missing .env surfaces EnvFileMissingError with the cp .env.example recovery hint", async () => {
            const harness = createKeyGenerateHarness(appDirectoryPath);

            const error = await expectRejection(harness.execute, EnvFileMissingError);

            expect(error.filePath).toBe(envFilePath());
            expect(error.message).toContain("cp .env.example .env");
        });
    });
});
