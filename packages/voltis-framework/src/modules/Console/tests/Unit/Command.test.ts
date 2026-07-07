import { describe, expect, test } from "bun:test";

import { Command } from "@voltis/modules/Console/Command";
import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { InvalidExitCodeError } from "@voltis/modules/Console/Errors/InvalidExitCodeError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { TrappableSignal } from "@voltis/modules/Console/Types/TrappableSignal";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Records trap() delegations instead of installing real process
 * listeners, so the test can pin that the Command base forwards the
 * exact signal value and handler reference it was given.
 */
class RecordingSignalTrapRegistry extends SignalTrapRegistry
{
    public readonly trappedCalls: Array<{
        readonly signals: TrappableSignal | readonly TrappableSignal[];
        readonly handler: (signal: TrappableSignal) => void;
    }> = [];

    public override trap(
        signals: TrappableSignal | readonly TrappableSignal[],
        handler: (signal: TrappableSignal) => void
    ): void
    {
        this.trappedCalls.push({ signals: signals, handler: handler });
    }
}

/**
 * Concrete subclass exposing the protected fail/succeed/trap surface,
 * plus the same io/context binding step the invoker performs before
 * any userland code on a command runs.
 */
class ProbeCommand extends Command
{
    public async handle(): Promise<number>
    {
        return Command.SUCCESS;
    }

    public bindForTest(io: ConsoleIo, context: CommandContext): void
    {
        this.io = io;
        this.context = context;
    }

    public callFail(message?: string, exitCode?: number): never
    {
        if (exitCode === undefined)
        {
            this.fail(message);
        }

        this.fail(message, exitCode);
    }

    public callSucceed(message?: string): number
    {
        return this.succeed(message);
    }

    public callTrap(
        signals: TrappableSignal | readonly TrappableSignal[],
        handler: (signal: TrappableSignal) => void
    ): void
    {
        this.trap(signals, handler);
    }
}

type BoundProbe = {
    readonly command: ProbeCommand;
    readonly trapRegistry: RecordingSignalTrapRegistry;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createBoundProbe(): BoundProbe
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

    const streams: ConsoleIoStreams = { stdout: stdoutStream, stderr: stderrStream };
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        streams
    );
    const trapRegistry = new RecordingSignalTrapRegistry();

    const context = new CommandContext({
        commandName: "probe:run",
        basePath: "/tmp",
        input: new Input({ signature: defineSignature("probe:run"), values: {} }),
        io: io,
        application: null,
        signalTrapRegistry: trapRegistry,
    });

    const command = new ProbeCommand();
    command.bindForTest(io, context);

    return {
        command: command,
        trapRegistry: trapRegistry,
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Command", () => {
    describe("exit-code statics — the framework's console vocabulary", () => {
        test("SUCCESS is 0, FAILURE is 1, INVALID is 2, mirroring the ExitCode constants", () => {
            expect(Command.SUCCESS).toBe(0);
            expect(Command.FAILURE).toBe(1);
            expect(Command.INVALID).toBe(2);

            expect(Command.SUCCESS).toBe(ExitCode.Success);
            expect(Command.FAILURE).toBe(ExitCode.Failure);
            expect(Command.INVALID).toBe(ExitCode.Invalid);
        });
    });

    describe("declarative static defaults", () => {
        test("auto-prompt is off, prompt text is empty, and no handler or validation is attached by default", () => {
            // These defaults are load-bearing: the invoker and the
            // missing-input prompting read them off every command class
            // that declares nothing — explicit over implicit.
            expect(Command.promptForMissingInput).toBe(false);
            expect(Command.promptText).toEqual({});
            expect(Command.exceptionHandler).toBeNull();
            expect(Command.validation).toBeNull();
        });
    });

    describe("fail() — unwinding with a CommandFailedError", () => {
        test("with no arguments throws CommandFailedError carrying 'Command failed.' and exit code 1", () => {
            const probe = createBoundProbe();

            try
            {
                probe.command.callFail();
                throw new Error("Expected fail() to throw CommandFailedError.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(CommandFailedError);

                const failure = error as CommandFailedError;
                expect(failure.message).toBe("Command failed.");
                expect(failure.exitCode).toBe(ExitCode.Failure);
            }
        });

        test("an out-of-range exit code is rejected at construction — fail('...', 256) must not truncate to a success exit", () => {
            const probe = createBoundProbe();

            expect(() => probe.command.callFail("Deploy failed.", 256)).toThrow(InvalidExitCodeError);
            expect(() => probe.command.callFail("Deploy failed.", -1)).toThrow(InvalidExitCodeError);
            expect(() => probe.command.callFail("Deploy failed.", 1.5)).toThrow(InvalidExitCodeError);
        });

        test("carries both a custom message and a custom exit code", () => {
            const probe = createBoundProbe();

            try
            {
                probe.command.callFail("Nothing left to sync.", 3);
                throw new Error("Expected fail() to throw CommandFailedError.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(CommandFailedError);

                const failure = error as CommandFailedError;
                expect(failure.message).toBe("Nothing left to sync.");
                expect(failure.exitCode).toBe(3);
            }
        });

        test("a custom message alone keeps the default exit code 1", () => {
            const probe = createBoundProbe();

            try
            {
                probe.command.callFail("Sync target unreachable.");
                throw new Error("Expected fail() to throw CommandFailedError.");
            }
            catch (error)
            {
                const failure = error as CommandFailedError;
                expect(failure).toBeInstanceOf(CommandFailedError);
                expect(failure.exitCode).toBe(ExitCode.Failure);
            }
        });

        test("an empty-string message is respected, not replaced by the default (?? semantics, not ||)", () => {
            const probe = createBoundProbe();

            try
            {
                probe.command.callFail("");
                throw new Error("Expected fail() to throw CommandFailedError.");
            }
            catch (error)
            {
                const failure = error as CommandFailedError;
                expect(failure).toBeInstanceOf(CommandFailedError);
                expect(failure.message).toBe("");
            }
        });

        test("carries any numeric exit code the command chooses — including 0", () => {
            // The contract is "carries the chosen number", not "validates
            // that it looks like a failure" — commands own their exit codes.
            const probe = createBoundProbe();

            try
            {
                probe.command.callFail("Odd but allowed.", 0);
                throw new Error("Expected fail() to throw CommandFailedError.");
            }
            catch (error)
            {
                expect((error as CommandFailedError).exitCode).toBe(0);
            }
        });

        test("fail() itself writes nothing — rendering belongs to the exception handler chain", () => {
            const probe = createBoundProbe();

            try
            {
                probe.command.callFail("Deployment failed.");
            }
            catch
            {
                // Unwinding is the behaviour under test.
            }

            expect(probe.stdout()).toBe("");
            expect(probe.stderr()).toBe("");
        });
    });

    describe("succeed() — returning 0 with an optional success line", () => {
        test("with no message returns 0 and writes nothing", () => {
            const probe = createBoundProbe();

            const exitCode = probe.command.callSucceed();

            expect(exitCode).toBe(ExitCode.Success);
            expect(probe.stdout()).toBe("");
            expect(probe.stderr()).toBe("");
        });

        test("with a message returns 0 and writes the message through io.success on stdout", () => {
            const probe = createBoundProbe();

            const exitCode = probe.command.callSucceed("All emails sent.");

            expect(exitCode).toBe(ExitCode.Success);
            // ANSI is off, so the success glyph is suppressed and the line
            // is exactly the message.
            expect(probe.stdout()).toBe("All emails sent.\n");
            expect(probe.stderr()).toBe("");
        });

        test("an empty-string message still emits a (blank) line — '' is a given message, not an omitted one", () => {
            const probe = createBoundProbe();

            const exitCode = probe.command.callSucceed("");

            expect(exitCode).toBe(ExitCode.Success);
            expect(probe.stdout()).toBe("\n");
        });
    });

    describe("trap() — delegating to the invocation's SignalTrapRegistry", () => {
        test("forwards a single signal and the exact handler reference to context.signalTrapRegistry", () => {
            const probe = createBoundProbe();
            const handler = (_signal: TrappableSignal): void => {};

            probe.command.callTrap("SIGINT", handler);

            expect(probe.trapRegistry.trappedCalls).toHaveLength(1);
            expect(probe.trapRegistry.trappedCalls[0]?.signals).toBe("SIGINT");
            expect(probe.trapRegistry.trappedCalls[0]?.handler).toBe(handler);
        });

        test("forwards a signal array unchanged — fan-out is the registry's job, not the command's", () => {
            const probe = createBoundProbe();
            const handler = (_signal: TrappableSignal): void => {};
            const signals: readonly TrappableSignal[] = ["SIGINT", "SIGTERM"];

            probe.command.callTrap(signals, handler);

            expect(probe.trapRegistry.trappedCalls).toHaveLength(1);
            expect(probe.trapRegistry.trappedCalls[0]?.signals).toBe(signals);
            expect(probe.trapRegistry.trappedCalls[0]?.handler).toBe(handler);
        });
    });
});
