import { describe, expect, test } from "bun:test";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import type { Application } from "@voltis/modules/System/Application";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function silentStream(): NodeJS.WriteStream
{
    return {
        isTTY: false,
        write: function (_chunk: string): boolean
        {
            return true;
        },
    } as unknown as NodeJS.WriteStream;
}

function createIo(options?: {
    readonly verbosity?: Verbosity;
    readonly interactive?: boolean;
}): ConsoleIo
{
    return new ConsoleIo(
        {
            verbosity: options?.verbosity ?? Verbosity.Normal,
            interactive: options?.interactive ?? false,
            ansiMode: AnsiMode.Never,
        },
        { stdout: silentStream(), stderr: silentStream() }
    );
}

function createInput(commandName: string = "probe:run"): Input
{
    return new Input({ signature: defineSignature(commandName), values: {} });
}

function createContext(options?: {
    readonly commandName?: string;
    readonly basePath?: string;
    readonly io?: ConsoleIo;
    readonly input?: Input;
    readonly application?: Application | null;
    readonly signalTrapRegistry?: SignalTrapRegistry;
}): CommandContext
{
    return new CommandContext({
        commandName: options?.commandName ?? "probe:run",
        basePath: options?.basePath ?? "/srv/app",
        input: options?.input ?? createInput(options?.commandName ?? "probe:run"),
        io: options?.io ?? createIo(),
        application: options?.application ?? null,
        signalTrapRegistry: options?.signalTrapRegistry ?? new SignalTrapRegistry(),
    });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("CommandContext", () => {
    describe("constructed fields round-trip unchanged", () => {
        test("commandName, basePath, input, io, and signalTrapRegistry are the exact values supplied", () => {
            const io = createIo();
            const input = createInput("key:generate");
            const signalTrapRegistry = new SignalTrapRegistry();

            const context = new CommandContext({
                commandName: "key:generate",
                basePath: "/srv/app",
                input: input,
                io: io,
                application: null,
                signalTrapRegistry: signalTrapRegistry,
            });

            expect(context.commandName).toBe("key:generate");
            expect(context.basePath).toBe("/srv/app");
            expect(context.input).toBe(input);
            expect(context.io).toBe(io);
            expect(context.signalTrapRegistry).toBe(signalTrapRegistry);
        });

        test("a base path containing non-ASCII characters is carried through untouched", () => {
            // basePath's domain genuinely includes unicode (a user's home
            // directory, say) — the context is a value carrier: no
            // normalisation, no truncation, even for surrogate pairs.
            const context = createContext({ basePath: "/Users/José/🗂️-projects/app" });

            expect(context.basePath).toBe("/Users/José/🗂️-projects/app");
        });
    });

    describe("application — the booted-vs-bootless tier marker", () => {
        test("is null on the bootless tier, where no app exists by design", () => {
            const context = createContext({ application: null });

            expect(context.application).toBeNull();
        });

        test("is the exact Application reference on the application tier", () => {
            const application = {} as Application;
            const context = createContext({ application: application });

            expect(context.application).toBe(application);
        });
    });

    describe("verbosity — derived from the wrapped io, never stored separately", () => {
        test("reflects every level the io was resolved with", () => {
            for (const level of [
                Verbosity.Quiet,
                Verbosity.Normal,
                Verbosity.Verbose,
                Verbosity.VeryVerbose,
                Verbosity.Debug,
            ])
            {
                const io = createIo({ verbosity: level });
                const context = createContext({ io: io });

                expect(context.verbosity).toBe(level);
                expect(context.verbosity).toBe(io.verbosity);
            }
        });
    });

    describe("quiet — true only at Verbosity.Quiet", () => {
        test("is true when the io runs under --quiet", () => {
            const context = createContext({ io: createIo({ verbosity: Verbosity.Quiet }) });

            expect(context.quiet).toBe(true);
        });

        test("is false at Normal and at every raised verbosity", () => {
            for (const level of [Verbosity.Normal, Verbosity.Verbose, Verbosity.VeryVerbose, Verbosity.Debug])
            {
                const context = createContext({ io: createIo({ verbosity: level }) });

                expect(context.quiet).toBe(false);
            }
        });
    });

    describe("interactive — mirrors the io's resolved interactivity", () => {
        test("is false when the streams are not TTYs, even though the preference asked for interactivity", () => {
            // ConsoleIo re-gates the preference against real TTYs on both
            // ends; the context must expose the io's resolved answer, not
            // the raw preference.
            const io = createIo({ interactive: true });
            const context = createContext({ io: io });

            expect(io.interactive).toBe(false);
            expect(context.interactive).toBe(false);
            expect(context.interactive).toBe(io.interactive);
        });

        test("is false when interactivity was never requested", () => {
            const io = createIo({ interactive: false });
            const context = createContext({ io: io });

            expect(context.interactive).toBe(false);
            expect(context.interactive).toBe(io.interactive);
        });
    });

    describe("state map — the console analogue of the HTTP Context state", () => {
        // A live per-invocation Map with the same semantics as the HTTP
        // Context state map, shared by the command handler and its
        // exception handlers for carrying computed data forward.

        test("set then get round-trips a typed value, and get returns undefined for a missing key", () => {
            const context = createContext();

            context.set<number>("report.rowCount", 42);

            expect(context.get<number>("report.rowCount")).toBe(42);
            expect(context.get<string>("never.stored")).toBeUndefined();
        });

        test("state returns the live map — writes through either surface are visible on the other", () => {
            const context = createContext();

            context.set("through.context", "a");
            context.state.set("through.map", "b");

            expect(context.state.get("through.context")).toBe("a");
            expect(context.get<string>("through.map")).toBe("b");
        });

        test("has and delete report and remove keys, with delete returning whether anything was removed", () => {
            const context = createContext();

            expect(context.has("flag")).toBe(false);

            context.set("flag", true);
            expect(context.has("flag")).toBe(true);

            expect(context.delete("flag")).toBe(true);
            expect(context.has("flag")).toBe(false);
            expect(context.delete("flag")).toBe(false);
        });

        test("state is per-instance — two contexts never share entries", () => {
            const firstContext = createContext();
            const secondContext = createContext();

            firstContext.set("owned.by", "first");

            expect(secondContext.has("owned.by")).toBe(false);
            expect(secondContext.state.size).toBe(0);
        });
    });

    describe("minification safety", () => {
        test("declares a displayName static naming the class as written", () => {
            expect(CommandContext.displayName).toBe("CommandContext");
        });
    });
});
