import { describe, expect, test } from "bun:test";

import { Command } from "@voltis/modules/Console/Command";
import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { DetachedControlCommand } from "@voltis/modules/Console/ServerControl/DetachedControlCommand";
import type { ResolvedEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";

/**
 * `DetachedControlCommand` is the base every `server:*` and `queue:*`
 * control command extends. Its `resolveEntry()` turns the shared
 * `--entry` / `--dist` pair into the file `server:start`, `server:restart`,
 * `queue:start` and `queue:restart` spawn, and `queue:restart` also passes
 * the entry a running supervisor recorded through it. `EntryResolver.test.ts`
 * pins the path arithmetic on its own, and the server command tests pin
 * the both-flags refusal through `handle()`. This file pins what the base
 * method adds: the paths are resolved against the command's own base path,
 * never the process's working directory, and the contradiction check asks
 * whether `--entry` was given at all, not whether its value is truthy.
 *
 * The commands are driven by a minimal concrete subclass bound to a
 * `CommandContext` the way the console invoker binds one.
 */

/** A base path that is never this test process's working directory. */
const BASE_PATH = "/srv/queue-app";

/** A concrete control command whose only job is to expose the base class's entry resolution. */
class EntryResolvingCommand extends DetachedControlCommand
{
    public static override readonly displayName: string = "EntryResolvingCommand";

    public handle(): number
    {
        return Command.SUCCESS;
    }

    public entryFor(explicitEntryPath: string | null, distRequested: boolean): ResolvedEntry
    {
        return this.resolveEntry(explicitEntryPath, distRequested);
    }
}

function commandAt(basePath: string): EntryResolvingCommand
{
    const captured = CapturedConsoleStreams.create();
    const io = new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);
    const input = new Input({ signature: defineSignature("entry:resolve"), values: {} });

    const context = new CommandContext({
        commandName: "entry:resolve",
        basePath: basePath,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    const command = new EntryResolvingCommand();

    // Mirrors ConsoleCommandInvoker.bindConsoleContext, which assigns the
    // protected io and context fields through a structural cast.
    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };
    consoleFields.context = context;
    consoleFields.io = io;

    return command;
}

/** Resolves an entry that must be refused, and hands back the refusal. */
function refusalOf(command: EntryResolvingCommand, explicitEntryPath: string | null, distRequested: boolean): CommandFailedError
{
    try
    {
        command.entryFor(explicitEntryPath, distRequested);
    }
    catch (refusal)
    {
        expect(refusal).toBeInstanceOf(CommandFailedError);

        return refusal as CommandFailedError;
    }

    throw new Error("Expected the entry to be refused, but it resolved.");
}

describe("DetachedControlCommand.resolveEntry — resolved against the command's base path", () =>
{
    test("neither flag resolves main.ts under the command's base path, never under the process's working directory", () =>
    {
        expect(process.cwd()).not.toBe(BASE_PATH);

        expect(commandAt(BASE_PATH).entryFor(null, false)).toEqual({
            absolutePath: "/srv/queue-app/main.ts",
            relativePath: "main.ts",
        });
    });

    test("--dist resolves the compiled bundle under the command's base path", () =>
    {
        expect(commandAt(BASE_PATH).entryFor(null, true)).toEqual({
            absolutePath: "/srv/queue-app/dist/main.compiled.js",
            relativePath: "dist/main.compiled.js",
        });
    });

    test("a relative --entry resolves under the command's base path and keeps the operator's spelling for the output", () =>
    {
        expect(commandAt(BASE_PATH).entryFor("bin/worker-entry.ts", false)).toEqual({
            absolutePath: "/srv/queue-app/bin/worker-entry.ts",
            relativePath: "bin/worker-entry.ts",
        });
    });

    test("two commands at two base paths resolve the same --entry to two files, since each reads its own context", () =>
    {
        const firstEntry = commandAt("/srv/first-app").entryFor("main.ts", false);
        const secondEntry = commandAt("/srv/second-app").entryFor("main.ts", false);

        expect(firstEntry.absolutePath).toBe("/srv/first-app/main.ts");
        expect(secondEntry.absolutePath).toBe("/srv/second-app/main.ts");
    });

    test("an entry a running supervisor recorded, passed without --dist as queue:restart passes it, resolves under the base path with no refusal", () =>
    {
        // The recorded entry of a supervisor started with --dist is the
        // bundle's relative path, and it is handed back as an explicit
        // entry with dist off, so the contradiction check never sees both.
        expect(commandAt(BASE_PATH).entryFor("dist/main.compiled.js", false)).toEqual({
            absolutePath: "/srv/queue-app/dist/main.compiled.js",
            relativePath: "dist/main.compiled.js",
        });
    });
});

describe("DetachedControlCommand.resolveEntry — --entry and --dist together are refused", () =>
{
    test("both flags fail as invalid input, exit code 2, naming the contradiction", () =>
    {
        const refusal = refusalOf(commandAt(BASE_PATH), "custom-entry.ts", true);

        expect(refusal.exitCode).toBe(ExitCode.Invalid);
        expect(refusal.message).toBe("Pass either --entry or --dist, not both.");
    });

    test("an empty --entry with --dist is refused too: the check is whether --entry was given, not whether its value is truthy", () =>
    {
        const refusal = refusalOf(commandAt(BASE_PATH), "", true);

        expect(refusal.exitCode).toBe(ExitCode.Invalid);
        expect(refusal.message).toBe("Pass either --entry or --dist, not both.");
    });
});
