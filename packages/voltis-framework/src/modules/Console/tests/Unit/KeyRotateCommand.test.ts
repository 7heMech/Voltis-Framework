import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { KeyRotateCommand } from "@voltis/modules/Console/Commands/KeyRotateCommand";
import { ApplicationKeyGenerator } from "@voltis/modules/Console/Env/ApplicationKeyGenerator";
import { EnvFileEditor } from "@voltis/modules/Console/Env/EnvFileEditor";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { KeyManager } from "@voltis/modules/Encryption/KeyManager";
import {
    getGlobalLogger,
    hasGlobalLogger,
    resetGlobalLogger,
    setGlobalLogger,
} from "@voltis/modules/Logging/GlobalLoggerAccessor";

/**
 * `voltis key:rotate` driven directly through `handle()` on the
 * bootless tier, like the KeyGenerateCommand suite. The rotation
 * contract under test: the fresh key replaces APP_KEY, the retiring key
 * PREPENDS to APP_PREVIOUS_KEYS (most-recent-first, deduplicated by
 * kid), both writes land in one atomic save, and key material never
 * reaches the output — only kids do.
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

function createKeyRotateHarness(basePath: string, flags?: { readonly force?: boolean }): CommandHarness
{
    const captured = createCapturedStreams();

    // Non-TTY captured streams force interactive === false — the
    // non-interactive branch is guaranteed, never environment-dependent.
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        captured.streams
    );

    const input = new Input({
        signature: KeyRotateCommand.signature,
        values: { force: flags?.force ?? false },
    });

    const context = new CommandContext({
        commandName: "key:rotate",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new KeyRotateCommand();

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

function extractEnvValue(envContents: string, key: string): string
{
    const match = new RegExp(`^${key}=(.*)$`, "m").exec(envContents);

    if (match === null)
    {
        throw new Error(`Expected the .env contents to contain a ${key} line.`);
    }

    return match[1] as string;
}

describe("KeyRotateCommand", () => {
    describe("handle — nothing to rotate", () => {
        test("a missing APP_KEY fails with exit code 1 pointing the operator at key:generate", async () => {
            await writeEnvFile("APP_NAME=demo\n");
            const harness = createKeyRotateHarness(appDirectoryPath, { force: true });

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Failure);
            expect(failure.message).toContain("Nothing to rotate");
            expect(failure.message).toContain("voltis key:generate");
            expect(await readEnvFile()).toBe("APP_NAME=demo\n");
        });

        test("an empty `APP_KEY=` line counts as unset and takes the same nothing-to-rotate path", async () => {
            await writeEnvFile("APP_KEY=\n");
            const harness = createKeyRotateHarness(appDirectoryPath, { force: true });

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.message).toContain("Nothing to rotate");
        });
    });

    describe("handle — happy rotation with --force", () => {
        test("writes the fresh APP_KEY and moves the old key into APP_PREVIOUS_KEYS in a single save, printing kids but never material", async () => {
            const currentKey = ApplicationKeyGenerator.generate();
            await writeEnvFile(`APP_NAME=demo\nAPP_KEY=${currentKey.raw}\n`);
            const harness = createKeyRotateHarness(appDirectoryPath, { force: true });

            const saveSpy = spyOn(EnvFileEditor.prototype, "save");

            try
            {
                const exitCode = await harness.execute();

                expect(exitCode).toBe(ExitCode.Success);

                // Both key writes land through ONE atomic save — no
                // intermediate on-disk state with only APP_KEY swapped.
                expect(saveSpy).toHaveBeenCalledTimes(1);
            }
            finally
            {
                saveSpy.mockRestore();
            }

            const savedContents = await readEnvFile();
            const newRaw = extractEnvValue(savedContents, "APP_KEY");
            const newMaterial = KeyManager.parseAppKey(newRaw);

            expect(newRaw).not.toBe(currentKey.raw);
            expect(savedContents).toBe(
                `APP_NAME=demo\nAPP_KEY=${newRaw}\nAPP_PREVIOUS_KEYS=${currentKey.raw}\n`
            );

            expect(harness.stdout()).toContain("Application key rotated.");
            expect(harness.stdout()).toContain(`new key kid: ${newMaterial.kid}`);
            expect(harness.stdout()).toContain(`previous keys: 1 (most recent: ${currentKey.material.kid})`);

            // The mixed-fleet deployment warning goes to stderr.
            expect(harness.stderr()).toContain("Deploy the updated .env to EVERY instance together");

            // Secrecy: no key material on either stream — kids only.
            const newBase64Portion = newRaw.slice(APP_KEY_PREFIX.length);
            const oldBase64Portion = currentKey.raw.slice(APP_KEY_PREFIX.length);
            expect(harness.stdout().includes(newBase64Portion)).toBe(false);
            expect(harness.stdout().includes(oldBase64Portion)).toBe(false);
            expect(harness.stderr().includes(newBase64Portion)).toBe(false);
            expect(harness.stderr().includes(oldBase64Portion)).toBe(false);
        });

        test("existing previous keys are retained in order behind the newly retired key", async () => {
            const oldestKey = ApplicationKeyGenerator.generate();
            const currentKey = ApplicationKeyGenerator.generate();
            await writeEnvFile(
                `APP_KEY=${currentKey.raw}\nAPP_PREVIOUS_KEYS=${oldestKey.raw}\n`
            );
            const harness = createKeyRotateHarness(appDirectoryPath, { force: true });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);

            const savedContents = await readEnvFile();
            const previousKeysValue = extractEnvValue(savedContents, "APP_PREVIOUS_KEYS");

            // Most-recent-first: the retiring key prepends, the older key follows.
            expect(previousKeysValue).toBe(`${currentKey.raw},${oldestKey.raw}`);
            expect(harness.stdout()).toContain(`previous keys: 2 (most recent: ${currentKey.material.kid})`);
        });

        test("two sequential rotations stack the retired keys most-recent-first", async () => {
            const firstKey = ApplicationKeyGenerator.generate();
            await writeEnvFile(`APP_KEY=${firstKey.raw}\n`);

            const firstRotation = createKeyRotateHarness(appDirectoryPath, { force: true });
            await firstRotation.execute();
            const secondRaw = extractEnvValue(await readEnvFile(), "APP_KEY");

            const secondRotation = createKeyRotateHarness(appDirectoryPath, { force: true });
            await secondRotation.execute();

            const finalContents = await readEnvFile();
            const finalRaw = extractEnvValue(finalContents, "APP_KEY");
            const previousKeysValue = extractEnvValue(finalContents, "APP_PREVIOUS_KEYS");

            expect(finalRaw).not.toBe(secondRaw);
            expect(finalRaw).not.toBe(firstKey.raw);
            expect(previousKeysValue).toBe(`${secondRaw},${firstKey.raw}`);
        });

        test("a current key the operator re-inserted into APP_PREVIOUS_KEYS is deduplicated by kid — it appears exactly once after rotation", async () => {
            const currentKey = ApplicationKeyGenerator.generate();

            // Operator mistake: the current key is ALSO listed as a previous
            // key. The rotation must not produce a duplicate entry.
            await writeEnvFile(
                `APP_KEY=${currentKey.raw}\nAPP_PREVIOUS_KEYS=${currentKey.raw}\n`
            );
            const harness = createKeyRotateHarness(appDirectoryPath, { force: true });

            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Success);

            const previousKeysValue = extractEnvValue(await readEnvFile(), "APP_PREVIOUS_KEYS");

            expect(previousKeysValue).toBe(currentKey.raw);
            expect(previousKeysValue.split(",")).toHaveLength(1);
        });
    });

    describe("handle — confirmation guard", () => {
        test("without --force in a non-interactive context it refuses via CommandFailedError (exit code 1), leaving the file byte-identical", async () => {
            const currentKey = ApplicationKeyGenerator.generate();
            const originalContents = `APP_KEY=${currentKey.raw}\n`;
            await writeEnvFile(originalContents);
            const harness = createKeyRotateHarness(appDirectoryPath);

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Failure);
            expect(failure.message).toBe("Pass --force to rotate the application key non-interactively.");
            expect(await readEnvFile()).toBe(originalContents);
        });
    });

    describe("handle — malformed keys fail loud", () => {
        test("a malformed APP_KEY fails with the malformed-key message pointing at key:generate --force, not the nothing-to-rotate message", async () => {
            await writeEnvFile("APP_KEY=not-a-real-key\n");
            const harness = createKeyRotateHarness(appDirectoryPath, { force: true });

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Failure);
            expect(failure.message).toContain("APP_KEY is malformed");
            expect(failure.message).toContain("voltis key:generate --force");
            expect(failure.message.includes("Nothing to rotate")).toBe(false);
            expect(await readEnvFile()).toBe("APP_KEY=not-a-real-key\n");
        });

        test("a malformed APP_PREVIOUS_KEYS entry fails with guidance naming the entry index — the same friendly shape as a malformed APP_KEY", async () => {
            const currentKey = ApplicationKeyGenerator.generate();
            const originalContents = `APP_KEY=${currentKey.raw}\nAPP_PREVIOUS_KEYS=garbage\n`;
            await writeEnvFile(originalContents);
            const harness = createKeyRotateHarness(appDirectoryPath, { force: true });

            const failure = await expectRejection(harness.execute, CommandFailedError);

            expect(failure.exitCode).toBe(ExitCode.Failure);
            expect(failure.message).toContain("APP_PREVIOUS_KEYS is malformed");
            expect(failure.message).toContain("entry #1");
            expect(await readEnvFile()).toBe(originalContents);
        });

        test("a duplicated APP_PREVIOUS_KEYS entry fails with remove-the-duplicate guidance — never the framework-bug diagnosis", async () => {
            const currentKey = ApplicationKeyGenerator.generate();
            const previousKey = ApplicationKeyGenerator.generate();
            const originalContents =
                `APP_KEY=${currentKey.raw}\nAPP_PREVIOUS_KEYS=${previousKey.raw},${previousKey.raw}\n`;
            await writeEnvFile(originalContents);
            const harness = createKeyRotateHarness(appDirectoryPath, { force: true });

            // The real CLI runs bootless with no global logger bound —
            // pin that reality even when another suite in this process
            // has left one installed.
            const previousLogger = hasGlobalLogger() ? getGlobalLogger() : null;
            resetGlobalLogger();

            try
            {
                const failure = await expectRejection(harness.execute, CommandFailedError);

                expect(failure.exitCode).toBe(ExitCode.Failure);
                expect(failure.message).toContain("APP_PREVIOUS_KEYS contains the same key more than once");
                expect(failure.message).toContain("remove the duplicate entry");

                // The misdiagnosis this guards against: blaming a
                // framework module-order bug and pointing at a test
                // helper for an operator's .env edit.
                expect(failure.message.includes("framework-level bug")).toBe(false);
                expect(failure.message.includes("installCapturingLogger")).toBe(false);

                expect(await readEnvFile()).toBe(originalContents);
            }
            finally
            {
                if (previousLogger !== null)
                {
                    setGlobalLogger(previousLogger);
                }
            }
        });
    });
});
