import type { Input } from "@voltis/modules/Console/Input/Input";
import type { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import type { Application } from "@voltis/modules/System/Application";

export type CommandContextOptions = {
    readonly commandName: string;
    readonly basePath: string;
    readonly input: Input;
    readonly io: ConsoleIo;
    readonly application: Application | null;
    readonly signalTrapRegistry: SignalTrapRegistry;
};

/**
 * The per-invocation context for the console channel — the sibling of
 * the HTTP layer's `Context`. Carries everything about the current
 * command run that is not the typed input itself, and is what
 * console exception handlers receive as their channel context.
 *
 * `application` is the booted `Application` on the application tier
 * and `null` on the bootless tier (build, compile, key commands),
 * where no app exists by design.
 */
export class CommandContext
{
    public static readonly displayName: string = "CommandContext";

    public readonly commandName: string;
    public readonly basePath: string;
    public readonly input: Input;
    public readonly io: ConsoleIo;
    public readonly application: Application | null;

    /** Framework-internal — the invoker disposes this after `handle()` settles. */
    public readonly signalTrapRegistry: SignalTrapRegistry;

    public constructor(options: CommandContextOptions)
    {
        this.commandName = options.commandName;
        this.basePath = options.basePath;
        this.input = options.input;
        this.io = options.io;
        this.application = options.application;
        this.signalTrapRegistry = options.signalTrapRegistry;
    }

    public get verbosity(): Verbosity
    {
        return this.io.verbosity;
    }

    public get quiet(): boolean
    {
        return this.io.isQuiet();
    }

    public get interactive(): boolean
    {
        return this.io.interactive;
    }
}
