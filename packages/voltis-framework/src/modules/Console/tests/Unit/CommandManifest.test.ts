import { describe, expect, test } from "bun:test";

import { CommandManifest } from "#voltis/modules/Console/Manifest/CommandManifest";
import {
    commandManifestSchemaVersion,
    type CommandManifestCommand,
    type CommandManifestFile,
    type CommandManifestFileEntry,
} from "#voltis/modules/Console/Manifest/CommandManifestEntry";
import { SignatureArgvParser } from "#voltis/modules/Console/Parsing/SignatureArgvParser";
import { ArgumentKind } from "#voltis/modules/Console/Signature/SignatureDefinitions";
import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";

function buildManifestCommand(
    commandName: string,
    overrides: Partial<Omit<CommandManifestCommand, "commandName">> = {}
): CommandManifestCommand
{
    return {
        commandName: commandName,
        description: null,
        classKey: `modules/Demo/Interface/Commands/DemoCommand.ts#DemoCommand`,
        className: "DemoCommand",
        exportKind: ClassExportKind.NAMED,
        registryNamedExportIdentifier: "DemoCommand",
        promptForMissingInput: false,
        signature: { arguments: [], options: [] },
        ...overrides,
    };
}

function buildManifestFile(entries: readonly CommandManifestFileEntry[]): CommandManifestFile
{
    return {
        schemaVersion: commandManifestSchemaVersion,
        basePath: "/app",
        entries: entries,
    };
}

function buildFileEntry(
    fileRelativePath: string,
    commands: readonly CommandManifestCommand[]
): CommandManifestFileEntry
{
    return {
        fileRelativePath: fileRelativePath,
        sha256Hash: `hash-of-${fileRelativePath}`,
        commands: commands,
    };
}

describe("CommandManifest", () => {
    describe("findByName", () => {
        test("returns the command no matter which file entry declared it", () => {
            const manifest = new CommandManifest(buildManifestFile([
                buildFileEntry("modules/Billing/Interface/Commands/SyncInvoicesCommand.ts", [
                    buildManifestCommand("invoices:sync"),
                ]),
                buildFileEntry("shared/Interface/Commands/CleanupCommand.ts", [
                    buildManifestCommand("cleanup:run", { className: "CleanupCommand" }),
                ]),
            ]));

            expect(manifest.findByName("invoices:sync")?.commandName).toBe("invoices:sync");
            expect(manifest.findByName("cleanup:run")?.className).toBe("CleanupCommand");
        });

        test("returns null for a name no command declares", () => {
            const manifest = new CommandManifest(buildManifestFile([
                buildFileEntry("modules/Billing/Interface/Commands/SyncInvoicesCommand.ts", [
                    buildManifestCommand("invoices:sync"),
                ]),
            ]));

            expect(manifest.findByName("frobnicate")).toBeNull();
        });

        test("lookup is exact and case-sensitive — 'Invoices:Sync' does not match 'invoices:sync'", () => {
            const manifest = new CommandManifest(buildManifestFile([
                buildFileEntry("modules/Billing/Interface/Commands/SyncInvoicesCommand.ts", [
                    buildManifestCommand("invoices:sync"),
                ]),
            ]));

            expect(manifest.findByName("Invoices:Sync")).toBeNull();
        });
    });

    describe("allCommands and commandNames", () => {
        test("flattens every file entry's commands in manifest order", () => {
            const manifest = new CommandManifest(buildManifestFile([
                buildFileEntry("modules/Audit/Interface/Commands/PruneAuditLogCommand.ts", [
                    buildManifestCommand("audit:prune"),
                ]),
                buildFileEntry("modules/Cache/Interface/Commands/CacheCommands.ts", [
                    buildManifestCommand("cache:warm"),
                    buildManifestCommand("cache:clear"),
                ]),
            ]));

            expect(manifest.allCommands().map((command) => command.commandName)).toEqual([
                "audit:prune",
                "cache:warm",
                "cache:clear",
            ]);
            expect(manifest.commandNames()).toEqual(["audit:prune", "cache:warm", "cache:clear"]);
        });
    });

    describe("empty()", () => {
        test("produces a manifest with no commands and null lookups", () => {
            const manifest = CommandManifest.empty();

            expect(manifest.allCommands()).toEqual([]);
            expect(manifest.commandNames()).toEqual([]);
            expect(manifest.findByName("anything")).toBeNull();
        });
    });

    describe("grammarViewFor", () => {
        test("rebuilds the full grammar surface from a serialised command", () => {
            const command = buildManifestCommand("email:send", {
                signature: {
                    arguments: [
                        {
                            name: "user",
                            kind: ArgumentKind.Single,
                            required: true,
                            defaultValue: null,
                            description: "The user id",
                        },
                        {
                            name: "attachments",
                            kind: ArgumentKind.Array,
                            required: false,
                            defaultValue: null,
                            description: "Extra file paths",
                        },
                    ],
                    options: [
                        {
                            name: "queue",
                            shortcut: "Q",
                            takesValue: true,
                            array: false,
                            required: false,
                            defaultValue: "transactional",
                            description: "Queue name",
                        },
                        {
                            name: "force",
                            shortcut: "f",
                            takesValue: false,
                            array: false,
                            required: false,
                            defaultValue: null,
                            description: "Skip confirmation",
                        },
                    ],
                },
            });

            const grammarView = CommandManifest.grammarViewFor(command);

            expect(grammarView.commandName).toBe("email:send");
            expect(grammarView.argumentDefinitions).toEqual([
                {
                    name: "user",
                    kind: ArgumentKind.Single,
                    required: true,
                    defaultValue: null,
                    description: "The user id",
                },
                {
                    name: "attachments",
                    kind: ArgumentKind.Array,
                    required: false,
                    defaultValue: null,
                    description: "Extra file paths",
                },
            ]);
            expect(grammarView.optionDefinitions).toEqual([
                {
                    name: "queue",
                    shortcut: "Q",
                    takesValue: true,
                    array: false,
                    required: false,
                    defaultValue: "transactional",
                    description: "Queue name",
                },
                {
                    name: "force",
                    shortcut: "f",
                    takesValue: false,
                    array: false,
                    required: false,
                    defaultValue: null,
                    description: "Skip confirmation",
                },
            ]);
        });

        test("coerces an unrecognised argument kind to Single — defensive against hand-corrupted cache data", () => {
            const command = buildManifestCommand("corrupt:kind", {
                signature: {
                    arguments: [
                        {
                            name: "target",
                            // A cache file is plain JSON, so a stale or
                            // hand-edited entry can carry any string here.
                            kind: "bogus-kind" as ArgumentKind,
                            required: true,
                            defaultValue: null,
                            description: null,
                        },
                    ],
                    options: [],
                },
            });

            const grammarView = CommandManifest.grammarViewFor(command);

            expect(grammarView.argumentDefinitions[0]?.kind).toBe(ArgumentKind.Single);
        });

        test("the rebuilt grammar view is parser-usable — argv parses against it with no issues", () => {
            const command = buildManifestCommand("email:send", {
                signature: {
                    arguments: [
                        {
                            name: "user",
                            kind: ArgumentKind.Single,
                            required: true,
                            defaultValue: null,
                            description: null,
                        },
                    ],
                    options: [
                        {
                            name: "queue",
                            shortcut: "Q",
                            takesValue: true,
                            array: false,
                            required: false,
                            defaultValue: null,
                            description: null,
                        },
                        {
                            name: "force",
                            shortcut: "f",
                            takesValue: false,
                            array: false,
                            required: false,
                            defaultValue: null,
                            description: null,
                        },
                    ],
                },
            });

            const outcome = new SignatureArgvParser().parse(
                CommandManifest.grammarViewFor(command),
                ["alice", "--queue=redis", "--force"]
            );

            expect(outcome.issues).toEqual([]);
            expect(outcome.values.user).toBe("alice");
            expect(outcome.values.queue).toBe("redis");
            expect(outcome.values.force).toBe(true);
        });
    });
});
