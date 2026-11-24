import { CommandContext } from "@voltis/modules/Console/CommandContext";
import type { Command } from "@voltis/modules/Console/Command";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type { ParsedArgumentValues } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import type { AnyCommandSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import type { Application } from "@voltis/modules/System/Application";

/** What a command run in a test ended with: the exit code `handle()` returned, or the failure `this.fail()` threw. */
export type CommandRunOutcome =
    | { readonly outcome: "exited"; readonly exitCode: number }
    | { readonly outcome: "failed"; readonly failure: CommandFailedError };

/** What a test gives to run one command. */
export type CommandTestRunOptions<SignatureType extends AnyCommandSignature> = {
    readonly command: Command;
    readonly commandName: string;
    readonly signature: SignatureType;

    /** The parsed values of the command's options and arguments, as the parser hands them over. */
    readonly values: ParsedArgumentValues;

    /** The booted application the command reads, or a stand-in holding the container it resolves from. */
    readonly application: Application | null;

    /** The application's root the command reads its files under, or `/` when the command reads none. */
    readonly basePath?: string;

    readonly io: ConsoleIo;

    /** Calls the command's own `handle()`, whose input type only the caller knows. */
    readonly handle: (input: Input<SignatureType>) => Promise<number>;
};

/**
 * Runs one command in a test, as the console invoker runs it: its input
 * built from parsed values, its context and console bound onto it, then
 * `handle()` called. A `CommandFailedError` its `this.fail()` throws is
 * handed back as the outcome, with the exit code the console would exit
 * with; any other error is thrown on, as it would reach the exception
 * handlers.
 */
export class CommandTestRunner
{
    public static readonly displayName: string = "CommandTestRunner";

    public static async run<SignatureType extends AnyCommandSignature>(
        options: CommandTestRunOptions<SignatureType>
    ): Promise<CommandRunOutcome>
    {
        const input = new Input({ signature: options.signature, values: options.values });
        const context = new CommandContext({
            commandName: options.commandName,
            basePath: options.basePath ?? "/",
            input: input,
            io: options.io,
            application: options.application,
            signalTrapRegistry: new SignalTrapRegistry(),
        });
        const consoleFields = options.command as unknown as { io: ConsoleIo; context: CommandContext };

        consoleFields.context = context;
        consoleFields.io = options.io;

        try
        {
            return { outcome: "exited", exitCode: await options.handle(input) };
        }
        catch (failure)
        {
            if (failure instanceof CommandFailedError)
            {
                return { outcome: "failed", failure: failure };
            }

            throw failure;
        }
    }
}
