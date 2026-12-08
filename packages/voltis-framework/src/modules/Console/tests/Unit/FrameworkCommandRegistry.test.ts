import { describe, expect, test } from "bun:test";

import { Command } from "@voltis/modules/Console/Command";
import { BuildCommand } from "@voltis/modules/Console/Commands/BuildCommand";
import { CompileCommand } from "@voltis/modules/Console/Commands/CompileCommand";
import { KeyGenerateCommand } from "@voltis/modules/Console/Commands/KeyGenerateCommand";
import { KeyRotateCommand } from "@voltis/modules/Console/Commands/KeyRotateCommand";
import { SchemaValidateCommand } from "@voltis/modules/Console/Commands/SchemaValidateCommand";
import { ServeCommand } from "@voltis/modules/Console/Commands/ServeCommand";
import { CommandCreateCommand } from "@voltis/modules/Console/Generators/CommandCreateCommand";
import { ControllerCreateCommand } from "@voltis/modules/Console/Generators/ControllerCreateCommand";
import { FacadeCreateCommand } from "@voltis/modules/Console/Generators/FacadeCreateCommand";
import { MiddlewareCreateCommand } from "@voltis/modules/Console/Generators/MiddlewareCreateCommand";
import { RequestCreateCommand } from "@voltis/modules/Console/Generators/RequestCreateCommand";
import { TableCreateCommand } from "@voltis/modules/Console/Generators/TableCreateCommand";
import {
    FrameworkCommandRegistry,
    FrameworkCommandTier,
    type FrameworkCommandCreationContext,
} from "@voltis/modules/Console/Registry/FrameworkCommandRegistry";

/**
 * The framework command set is a deliberate, closed contract: exactly
 * these names, each on exactly this tier. A command silently gaining or
 * losing bootless status would change what runs in CI with no `.env`,
 * so the tier table below is asserted name-by-name.
 */
const expectedTiersByCommandName: ReadonlyMap<string, FrameworkCommandTier> = new Map([
    ["compile", FrameworkCommandTier.Bootless],
    ["build", FrameworkCommandTier.Bootless],
    ["serve", FrameworkCommandTier.Application],
    // dev only supervises: the server it starts boots the app, and it
    // must keep watching while the app's current code does not boot,
    // so the change that fixes it starts the server again.
    ["dev", FrameworkCommandTier.Bootless],
    // The queue's job commands read config/queue.ts and
    // config/database.ts, and a worker runs jobs through the booted
    // container, so each needs the booted application.
    ["queue:install-tables", FrameworkCommandTier.Application],
    ["queue:work", FrameworkCommandTier.Application],
    ["queue:failed", FrameworkCommandTier.Application],
    ["queue:retry", FrameworkCommandTier.Application],
    ["queue:stats", FrameworkCommandTier.Application],
    // The session's commands read config/session.ts and
    // config/database.ts, and the revocations dispatch their events
    // through the booted Events module, so each needs the booted
    // application.
    ["session:install-table", FrameworkCommandTier.Application],
    ["session:prune", FrameworkCommandTier.Application],
    ["session:revoke", FrameworkCommandTier.Application],
    // The mail history's commands read config/mail.ts and
    // config/database.ts, so each needs the booted application.
    ["mail:install-table", FrameworkCommandTier.Application],
    ["mail:prune", FrameworkCommandTier.Application],
    // The users table's name, key and options come from the declaration
    // the app gives Auth.configure() as its modules boot, so the install
    // needs the booted application.
    ["auth:install-tables", FrameworkCommandTier.Application],
    // The prune reads the tables config/auth.ts names, on the connection
    // of the users table the app gives Auth.configure(), so it needs the
    // booted application.
    ["auth:prune", FrameworkCommandTier.Application],
    // The supervisor's commands are Bootless as the server:* ones are:
    // stop/status/restart must work even when the app's current code
    // would not boot, and the supervisor needs no config or env, since
    // each worker it starts boots the app itself.
    ["queue:start", FrameworkCommandTier.Bootless],
    ["queue:stop", FrameworkCommandTier.Bootless],
    ["queue:restart", FrameworkCommandTier.Bootless],
    ["queue:status", FrameworkCommandTier.Bootless],
    // The server:* commands are Bootless by necessity: stop/status/
    // restart must work even when the app's current code would not
    // boot, and start spawns a child that boots anyway (the
    // single-instance guard arms in the child's own run(), not here).
    ["server:start", FrameworkCommandTier.Bootless],
    ["server:stop", FrameworkCommandTier.Bootless],
    ["server:status", FrameworkCommandTier.Bootless],
    ["server:restart", FrameworkCommandTier.Bootless],
    ["key:generate", FrameworkCommandTier.Bootless],
    ["key:rotate", FrameworkCommandTier.Bootless],
    ["create:command", FrameworkCommandTier.Bootless],
    ["create:controller", FrameworkCommandTier.Bootless],
    ["create:facade", FrameworkCommandTier.Bootless],
    ["create:middleware", FrameworkCommandTier.Bootless],
    ["create:request", FrameworkCommandTier.Bootless],
    ["create:table", FrameworkCommandTier.Bootless],
    ["create:repository", FrameworkCommandTier.Bootless],
    ["create:resource", FrameworkCommandTier.Bootless],
    // schema:validate imports the app's schema files bootless, and
    // reports a file that needs a booted app rather than booting one.
    ["schema:validate", FrameworkCommandTier.Bootless],
    // The app's migrations run on the connections config/database.ts
    // declares, so the command needs the booted application. It is the
    // basic support the MVP ships, replaced when full migrations land.
    ["db:migrate", FrameworkCommandTier.Application],
]);

/** The bootless tier never has a container or application to offer. */
const bootlessCreationContext: FrameworkCommandCreationContext = {
    serviceContainer: null,
    application: null,
    basePath: "/tmp",
};

describe("FrameworkCommandRegistry", () => {
    describe("standard() — the framework command set", () => {
        test("contains exactly the expected command names, no more and no fewer", () => {
            const registry = FrameworkCommandRegistry.standard();

            const actualNames = [...registry.listCommandNames()].sort();
            const expectedNames = [...expectedTiersByCommandName.keys()].sort();

            expect(actualNames).toEqual(expectedNames);
        });

        test("every command sits on its declared tier — only serve, the queue's job commands and the session's commands require the booted application", () => {
            const registry = FrameworkCommandRegistry.standard();

            for (const [commandName, expectedTier] of expectedTiersByCommandName)
            {
                const entry = registry.find(commandName);

                expect(entry).not.toBeNull();
                expect(entry?.tier).toBe(expectedTier);
            }
        });

        test("`list` is not a registry entry — the list view is owned by the kernel itself", () => {
            const registry = FrameworkCommandRegistry.standard();

            expect(registry.find("list")).toBeNull();
        });
    });

    describe("find()", () => {
        test("a hit returns the entry carrying the statically imported command class by identity", () => {
            const registry = FrameworkCommandRegistry.standard();

            expect(registry.find("build")?.commandClass).toBe(BuildCommand);
            expect(registry.find("compile")?.commandClass).toBe(CompileCommand);
            expect(registry.find("serve")?.commandClass).toBe(ServeCommand);
            expect(registry.find("key:generate")?.commandClass).toBe(KeyGenerateCommand);
            expect(registry.find("key:rotate")?.commandClass).toBe(KeyRotateCommand);
            expect(registry.find("create:command")?.commandClass).toBe(CommandCreateCommand);
            expect(registry.find("create:controller")?.commandClass).toBe(ControllerCreateCommand);
            expect(registry.find("create:facade")?.commandClass).toBe(FacadeCreateCommand);
            expect(registry.find("create:middleware")?.commandClass).toBe(MiddlewareCreateCommand);
            expect(registry.find("create:request")?.commandClass).toBe(RequestCreateCommand);
            expect(registry.find("create:table")?.commandClass).toBe(TableCreateCommand);
            expect(registry.find("schema:validate")?.commandClass).toBe(SchemaValidateCommand);
        });

        test("a miss returns null rather than throwing", () => {
            const registry = FrameworkCommandRegistry.standard();

            expect(registry.find("frobnicate")).toBeNull();
        });

        test("lookup is exact — no case folding and no whitespace tolerance", () => {
            const registry = FrameworkCommandRegistry.standard();

            expect(registry.find("Build")).toBeNull();
            expect(registry.find("BUILD")).toBeNull();
            expect(registry.find("build ")).toBeNull();
            expect(registry.find(" build")).toBeNull();
        });

        test("the empty string is not a command name", () => {
            const registry = FrameworkCommandRegistry.standard();

            expect(registry.find("")).toBeNull();
        });
    });

    describe("findBootless()", () => {
        test("returns the entry for a bootless command", () => {
            const registry = FrameworkCommandRegistry.standard();

            const entry = registry.findBootless("key:generate");

            expect(entry).not.toBeNull();
            expect(entry?.commandClass).toBe(KeyGenerateCommand);
        });

        test("returns null for serve — the tier gate fires, not absence (find() still sees it)", () => {
            const registry = FrameworkCommandRegistry.standard();

            expect(registry.find("serve")).not.toBeNull();
            expect(registry.findBootless("serve")).toBeNull();
        });

        test("returns null for a name the registry does not know at all", () => {
            const registry = FrameworkCommandRegistry.standard();

            expect(registry.findBootless("frobnicate")).toBeNull();
        });
    });

    // `bun voltis` and an entry file's runFromCommandLine() both decide
    // through this check, so a command runs bootless through both or
    // through neither.
    describe("isBootlessInvocation()", () => {
        test.each([
            ["a bootless command alone", ["queue:stop"]],
            ["a bootless command with its own options", ["queue:start", "--workers=2", "--supervise"]],
            ["a bootless command after a global flag", ["--no-ansi", "server:status"]],
            ["a bootless command between global flags", ["-q", "key:generate", "--no-interaction"]],
        ])("is true for %s", (_label, argumentVector) => {
            expect(FrameworkCommandRegistry.standard().isBootlessInvocation(argumentVector)).toBe(true);
        });

        test.each([
            ["an application-tier command", ["queue:work"]],
            ["serve, which the registry knows but on the application tier", ["serve"]],
            ["a userland command name", ["calendar:sync"]],
            ["an empty command line", []],
            ["global flags with no command", ["--no-ansi", "-q"]],
            ["a bootless command name that is not the first word", ["queue:work", "queue:stop"]],
        ])("is false for %s", (_label, argumentVector) => {
            expect(FrameworkCommandRegistry.standard().isBootlessInvocation(argumentVector)).toBe(false);
        });
    });

    describe("create() factories", () => {
        test("every entry's create() returns an instance of its own commandClass, given the minimal bootless context", () => {
            const registry = FrameworkCommandRegistry.standard();

            for (const entry of registry.listEntries())
            {
                const instance = entry.create(bootlessCreationContext);

                expect(instance).toBeInstanceOf(entry.commandClass);
                expect(instance).toBeInstanceOf(Command);
            }
        });

        test("create() returns a fresh instance per call — factories never memoise", () => {
            const registry = FrameworkCommandRegistry.standard();
            const entry = registry.find("build");

            expect(entry).not.toBeNull();

            const firstInstance = entry?.create(bootlessCreationContext);
            const secondInstance = entry?.create(bootlessCreationContext);

            expect(firstInstance).not.toBe(secondInstance);
        });
    });

    describe("listEntries() and listCommandNames()", () => {
        test("both views agree with each other and with the entries' own signatures", () => {
            const registry = FrameworkCommandRegistry.standard();

            const entries = registry.listEntries();
            const names = registry.listCommandNames();

            expect(entries.length).toBe(names.length);
            expect(entries.map((entry) => entry.commandClass.signature.commandName)).toEqual([...names]);
        });
    });
});
