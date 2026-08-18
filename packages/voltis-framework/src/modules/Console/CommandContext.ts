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

    private readonly stateMap: Map<string, unknown>;

    public constructor(options: CommandContextOptions)
    {
        this.commandName = options.commandName;
        this.basePath = options.basePath;
        this.input = options.input;
        this.io = options.io;
        this.application = options.application;
        this.signalTrapRegistry = options.signalTrapRegistry;
        this.stateMap = new Map();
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

    /**
     * Get the state map for sharing data across the command run — the
     * console analogue of the HTTP `Context` state map, visible to the
     * command handler and its exception handlers alike.
     */
    public get state(): Map<string, unknown>
    {
        return this.stateMap;
    }

    /**
     * Set a value in the state
     */
    public set<StateType>(key: string, value: StateType): void
    {
        this.stateMap.set(key, value);
    }

    /**
     * Get a value from the state
     */
    public get<StateType>(key: string): StateType | undefined
    {
        return this.stateMap.get(key) as StateType | undefined;
    }

    /**
     * Check if a key exists in the state
     */
    public has(key: string): boolean
    {
        return this.stateMap.has(key);
    }

    /**
     * Delete a value from the state
     */
    public delete(key: string): boolean
    {
        return this.stateMap.delete(key);
    }
}
