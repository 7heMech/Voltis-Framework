import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath, sep } from "node:path";

import { CommandManifestCache } from "#voltis/modules/Console/Manifest/CommandManifestCache";
import {
    commandManifestSchemaVersion,
    type CommandManifestFileEntry,
} from "#voltis/modules/Console/Manifest/CommandManifestEntry";
import { ArgumentKind } from "#voltis/modules/Console/Signature/SignatureDefinitions";
import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";

function defaultCacheFilePath(basePath: string): string
{
    return joinPath(basePath, "storage", "framework", "cache", "command-manifest.json");
}

/**
 * A realistic full entry — nested signature definitions plus an emoji
 * description, so the round-trip assertions also cover the UTF-8
 * write/read path for non-ASCII text.
 */
function buildFileEntry(): CommandManifestFileEntry
{
    return {
        fileRelativePath: "modules/Deploy/Interface/Commands/DeployCommand.ts",
        sha256Hash: "a-fake-sha256-hash",
        commands: [
            {
                commandName: "deploy:run",
                description: "Deploys the app \u{1F680} to production",
                classKey: "modules/Deploy/Interface/Commands/DeployCommand.ts#DeployCommand",
                className: "DeployCommand",
                exportKind: ClassExportKind.NAMED,
                registryNamedExportIdentifier: "DeployCommand",
                promptForMissingInput: true,
                signature: {
                    arguments: [
                        {
                            name: "environment",
                            kind: ArgumentKind.Single,
                            required: true,
                            defaultValue: null,
                            description: "Target environment",
                        },
                    ],
                    options: [
                        {
                            name: "tag",
                            shortcut: "t",
                            takesValue: true,
                            array: true,
                            required: false,
                            defaultValue: null,
                            description: "Release tags",
                        },
                    ],
                },
            },
        ],
    };
}

describe("CommandManifestCache", () => {
    let tempBasePath: string;

    beforeEach(async () => {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-command-manifest-"));
    });

    afterEach(async () => {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("write then read round trip", () => {
        test("returns the exact payload that was written, including nested signature definitions and non-ASCII text", async () => {
            const cache = new CommandManifestCache(tempBasePath);
            const fileEntry = buildFileEntry();

            await cache.write([fileEntry]);

            const roundTripped = await cache.read();

            expect(roundTripped).not.toBeNull();
            expect(roundTripped?.schemaVersion).toBe(commandManifestSchemaVersion);
            expect(roundTripped?.basePath).toBe(tempBasePath);
            expect(roundTripped?.entries).toEqual([fileEntry]);
            expect(roundTripped?.entries[0]?.commands[0]?.description).toBe(
                "Deploys the app \u{1F680} to production"
            );
        });

        test("write returns the same payload it persisted", async () => {
            const cache = new CommandManifestCache(tempBasePath);
            const fileEntry = buildFileEntry();

            const writtenPayload = await cache.write([fileEntry]);

            expect(writtenPayload.schemaVersion).toBe(commandManifestSchemaVersion);
            expect(writtenPayload.basePath).toBe(tempBasePath);
            expect(writtenPayload.entries).toEqual([fileEntry]);
        });

        test("creates the cache directory recursively when it does not exist", async () => {
            const cache = new CommandManifestCache(tempBasePath);

            await cache.write([]);

            expect(await Bun.file(defaultCacheFilePath(tempBasePath)).exists()).toBe(true);
        });

        test("honours a custom relative cache path", async () => {
            const cache = new CommandManifestCache(tempBasePath, "custom/path/manifest.json");

            await cache.write([]);

            expect(await Bun.file(joinPath(tempBasePath, "custom", "path", "manifest.json")).exists()).toBe(true);
        });
    });

    describe("read — a bad cache is never an error, just a re-extract", () => {
        test("returns null when no cache file exists", async () => {
            const cache = new CommandManifestCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null (does not throw) when the cache file contains malformed JSON", async () => {
            await Bun.write(defaultCacheFilePath(tempBasePath), "this is not valid json{");

            const cache = new CommandManifestCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null (does not throw) when the cache file is truncated mid-document", async () => {
            const cache = new CommandManifestCache(tempBasePath);
            await cache.write([buildFileEntry()]);

            const fullText = await Bun.file(defaultCacheFilePath(tempBasePath)).text();
            await Bun.write(defaultCacheFilePath(tempBasePath), fullText.slice(0, Math.floor(fullText.length / 2)));

            expect(await cache.read()).toBeNull();
        });

        test("returns null when the cache file contains the JSON document `null`", async () => {
            await Bun.write(defaultCacheFilePath(tempBasePath), "null");

            const cache = new CommandManifestCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null when entries is not an array", async () => {
            await Bun.write(defaultCacheFilePath(tempBasePath), JSON.stringify({
                schemaVersion: commandManifestSchemaVersion,
                basePath: tempBasePath,
                entries: "not-an-array",
            }));

            const cache = new CommandManifestCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null when schemaVersion is a string rather than a number", async () => {
            await Bun.write(defaultCacheFilePath(tempBasePath), JSON.stringify({
                schemaVersion: String(commandManifestSchemaVersion),
                basePath: tempBasePath,
                entries: [],
            }));

            const cache = new CommandManifestCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null when the basePath field is missing", async () => {
            await Bun.write(defaultCacheFilePath(tempBasePath), JSON.stringify({
                schemaVersion: commandManifestSchemaVersion,
                entries: [],
            }));

            const cache = new CommandManifestCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });
    });

    describe("read — staleness checks", () => {
        test("returns null when the schemaVersion does not match the current schema version", async () => {
            await Bun.write(defaultCacheFilePath(tempBasePath), JSON.stringify({
                schemaVersion: commandManifestSchemaVersion + 999,
                basePath: tempBasePath,
                entries: [],
            }));

            const cache = new CommandManifestCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });

        test("returns null when the cache was written for a different basePath", async () => {
            await Bun.write(defaultCacheFilePath(tempBasePath), JSON.stringify({
                schemaVersion: commandManifestSchemaVersion,
                basePath: `${tempBasePath}${sep}other-app`,
                entries: [],
            }));

            const cache = new CommandManifestCache(tempBasePath);

            expect(await cache.read()).toBeNull();
        });
    });
});
