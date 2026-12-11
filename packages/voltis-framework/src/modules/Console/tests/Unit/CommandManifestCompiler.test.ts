import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { DuplicateCommandNameError } from "#voltis/modules/Console/Errors/DuplicateCommandNameError";
import { InvalidSignatureDefinitionError } from "#voltis/modules/Console/Errors/InvalidSignatureDefinitionError";
import { CommandManifestCompiler } from "#voltis/modules/Console/Manifest/CommandManifestCompiler";
import {
    commandManifestSchemaVersion,
    type CommandManifestFile,
    type CommandManifestFileEntry,
} from "#voltis/modules/Console/Manifest/CommandManifestEntry";

function cacheFilePath(basePath: string): string
{
    return joinPath(basePath, "storage", "framework", "cache", "command-manifest.json");
}

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

function commandSource(className: string, commandName: string, description: string): string
{
    return `import { Command, defineSignature } from "voltis/console";

export class ${className} extends Command
{
    public static readonly signature = defineSignature("${commandName}")
        .argument("target", { description: "The target" })
        .flag("force");

    public static readonly description = "${description}";
}
`;
}

async function readCacheFile(basePath: string): Promise<CommandManifestFile>
{
    return (await Bun.file(cacheFilePath(basePath)).json()) as CommandManifestFile;
}

function entryFor(cacheFile: CommandManifestFile, fileRelativePath: string): CommandManifestFileEntry
{
    const matchedEntry = cacheFile.entries.find((entry) => entry.fileRelativePath === fileRelativePath);

    if (matchedEntry === undefined)
    {
        throw new Error(`Expected a cache entry for '${fileRelativePath}' but none was written.`);
    }

    return matchedEntry;
}

describe("CommandManifestCompiler", () => {
    let tempBasePath: string;

    const moduleCommandPath = "modules/Billing/Interface/Commands/SyncInvoicesCommand.ts";
    const sharedCommandPath = "shared/Interface/Commands/CleanupCommand.ts";

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-command-manifest-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("compile — happy path", () => {
        test("compiles commands from module and shared roots into one manifest and writes the cache file", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, moduleCommandPath),
                commandSource("SyncInvoicesCommand", "invoices:sync", "Synchronises invoices")
            );
            await writeFixtureFile(
                joinPath(tempBasePath, sharedCommandPath),
                commandSource("CleanupCommand", "cleanup:run", "Removes stale artefacts")
            );

            const manifest = await new CommandManifestCompiler().compile(tempBasePath);

            expect(manifest.commandNames().toSorted()).toEqual(["cleanup:run", "invoices:sync"]);
            expect(manifest.findByName("invoices:sync")?.description).toBe("Synchronises invoices");
            expect(manifest.findByName("invoices:sync")?.classKey).toBe(`${moduleCommandPath}#SyncInvoicesCommand`);
            expect(manifest.findByName("cleanup:run")?.className).toBe("CleanupCommand");

            const cacheFile = await readCacheFile(tempBasePath);

            expect(cacheFile.schemaVersion).toBe(commandManifestSchemaVersion);
            expect(cacheFile.basePath).toBe(tempBasePath);
            expect(cacheFile.entries).toHaveLength(2);
        });

        test("an app with no command directories compiles to an empty manifest and still writes the cache", async () => {
            const manifest = await new CommandManifestCompiler().compile(tempBasePath);

            expect(manifest.allCommands()).toEqual([]);

            const cacheFile = await readCacheFile(tempBasePath);

            expect(cacheFile.entries).toEqual([]);
        });
    });

    describe("compile — per-file hash reuse against the cache", () => {
        test("a file whose hash is unchanged reuses its cached extraction verbatim — a marker planted in the cache survives recompilation", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, moduleCommandPath),
                commandSource("SyncInvoicesCommand", "invoices:sync", "Synchronises invoices")
            );
            await writeFixtureFile(
                joinPath(tempBasePath, sharedCommandPath),
                commandSource("CleanupCommand", "cleanup:run", "Removes stale artefacts")
            );

            await new CommandManifestCompiler().compile(tempBasePath);

            // Plant a sentinel inside the cached entry for the module
            // command (hash untouched). If the compiler re-extracted
            // the unchanged file, the sentinel would be overwritten by
            // the real source description.
            const cacheFile = await readCacheFile(tempBasePath);
            const poisonedCacheFile: CommandManifestFile = {
                ...cacheFile,
                entries: cacheFile.entries.map((entry) => {
                    if (entry.fileRelativePath !== moduleCommandPath)
                    {
                        return entry;
                    }

                    return {
                        ...entry,
                        commands: entry.commands.map((command) => ({
                            ...command,
                            description: "sentinel planted in the cache",
                        })),
                    };
                }),
            };
            await Bun.write(cacheFilePath(tempBasePath), JSON.stringify(poisonedCacheFile));

            // Edit only the shared command so exactly one file is stale.
            await writeFixtureFile(
                joinPath(tempBasePath, sharedCommandPath),
                commandSource("CleanupCommand", "cleanup:run", "Refreshed cleanup description")
            );

            const manifest = await new CommandManifestCompiler().compile(tempBasePath);

            expect(manifest.findByName("invoices:sync")?.description).toBe("sentinel planted in the cache");
            expect(manifest.findByName("cleanup:run")?.description).toBe("Refreshed cleanup description");
        });

        test("recompiling after editing one file re-hashes only that file and keeps the untouched entry byte-identical", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, moduleCommandPath),
                commandSource("SyncInvoicesCommand", "invoices:sync", "Synchronises invoices")
            );
            await writeFixtureFile(
                joinPath(tempBasePath, sharedCommandPath),
                commandSource("CleanupCommand", "cleanup:run", "Removes stale artefacts")
            );

            await new CommandManifestCompiler().compile(tempBasePath);
            const firstCacheFile = await readCacheFile(tempBasePath);

            await writeFixtureFile(
                joinPath(tempBasePath, sharedCommandPath),
                commandSource("CleanupCommand", "cleanup:run", "Refreshed cleanup description")
            );

            await new CommandManifestCompiler().compile(tempBasePath);
            const secondCacheFile = await readCacheFile(tempBasePath);

            const untouchedBefore = entryFor(firstCacheFile, moduleCommandPath);
            const untouchedAfter = entryFor(secondCacheFile, moduleCommandPath);

            expect(JSON.stringify(untouchedAfter)).toBe(JSON.stringify(untouchedBefore));

            const editedBefore = entryFor(firstCacheFile, sharedCommandPath);
            const editedAfter = entryFor(secondCacheFile, sharedCommandPath);

            expect(editedAfter.sha256Hash).not.toBe(editedBefore.sha256Hash);
            expect(editedAfter.commands[0]?.description).toBe("Refreshed cleanup description");
        });

        test("removing a source file drops its commands from the manifest and its entry from the cache", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, moduleCommandPath),
                commandSource("SyncInvoicesCommand", "invoices:sync", "Synchronises invoices")
            );
            await writeFixtureFile(
                joinPath(tempBasePath, sharedCommandPath),
                commandSource("CleanupCommand", "cleanup:run", "Removes stale artefacts")
            );

            await new CommandManifestCompiler().compile(tempBasePath);
            await rm(joinPath(tempBasePath, sharedCommandPath));

            const manifest = await new CommandManifestCompiler().compile(tempBasePath);

            expect(manifest.findByName("cleanup:run")).toBeNull();
            expect(manifest.findByName("invoices:sync")).not.toBeNull();

            const cacheFile = await readCacheFile(tempBasePath);

            expect(cacheFile.entries.map((entry) => entry.fileRelativePath)).toEqual([moduleCommandPath]);
        });
    });

    describe("compile — duplicate command names fail loud", () => {
        test("two classes in different files declaring the same command name throw DuplicateCommandNameError naming the collision, and no cache is written", async () => {
            await writeFixtureFile(
                joinPath(tempBasePath, "modules/Audit/Interface/Commands/AuditReportCommand.ts"),
                commandSource("AuditReportCommand", "reports:send", "Sends the audit report")
            );
            await writeFixtureFile(
                joinPath(tempBasePath, "shared/Interface/Commands/SharedReportCommand.ts"),
                commandSource("SharedReportCommand", "reports:send", "Sends the shared report")
            );

            let caughtError: unknown = null;

            try
            {
                await new CommandManifestCompiler().compile(tempBasePath);
            }
            catch (thrownError)
            {
                caughtError = thrownError;
            }

            expect(caughtError).toBeInstanceOf(DuplicateCommandNameError);

            const duplicateError = caughtError as DuplicateCommandNameError;

            expect(duplicateError.commandName).toBe("reports:send");
            expect(duplicateError.message).toContain("'reports:send' is declared more than once");
            expect(duplicateError.message).toContain(
                "AuditReportCommand (modules/Audit/Interface/Commands/AuditReportCommand.ts)"
            );
            expect(duplicateError.message).toContain(
                "SharedReportCommand (shared/Interface/Commands/SharedReportCommand.ts)"
            );

            // The duplicate check runs before the cache write, so a
            // failed compile must not leave a manifest behind.
            expect(await Bun.file(cacheFilePath(tempBasePath)).exists()).toBe(false);
        });

        test("two classes in the SAME file declaring the same command name also throw DuplicateCommandNameError", async () => {
            const source = `import { Command, defineSignature } from "voltis/console";

export class FirstGreetCommand extends Command
{
    public static readonly signature = defineSignature("greet");
}

export class SecondGreetCommand extends Command
{
    public static readonly signature = defineSignature("greet");
}
`;
            await writeFixtureFile(joinPath(tempBasePath, moduleCommandPath), source);

            let caughtError: unknown = null;

            try
            {
                await new CommandManifestCompiler().compile(tempBasePath);
            }
            catch (thrownError)
            {
                caughtError = thrownError;
            }

            expect(caughtError).toBeInstanceOf(DuplicateCommandNameError);
            expect((caughtError as DuplicateCommandNameError).commandName).toBe("greet");
            expect((caughtError as DuplicateCommandNameError).message).toContain("FirstGreetCommand");
            expect((caughtError as DuplicateCommandNameError).message).toContain("SecondGreetCommand");
        });
    });

    describe("compile — extraction failures propagate instead of skipping the file", () => {
        test("a command with a non-literal signature fails the whole compile, naming the file and class", async () => {
            const source = `import { Command, defineSignature } from "voltis/console";

const commandName = "broken:command";

export class BrokenCommand extends Command
{
    public static readonly signature = defineSignature(commandName);
}
`;
            await writeFixtureFile(joinPath(tempBasePath, moduleCommandPath), source);

            let caughtError: unknown = null;

            try
            {
                await new CommandManifestCompiler().compile(tempBasePath);
            }
            catch (thrownError)
            {
                caughtError = thrownError;
            }

            expect(caughtError).toBeInstanceOf(InvalidSignatureDefinitionError);

            const extractionError = caughtError as InvalidSignatureDefinitionError;

            expect(extractionError.message).toContain("BrokenCommand");
            expect(extractionError.message).toContain(moduleCommandPath);
            expect(extractionError.message).toContain("computed values cannot be read statically");
        });
    });
});
