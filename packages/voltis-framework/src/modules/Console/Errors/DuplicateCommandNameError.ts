import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when two command classes declare the same command name: two
 * scanned commands, when the manifest is compiled, or a userland command
 * and one the framework answers itself (its own commands and `list`),
 * when the console kernel is built — whether the userland command was
 * scanned or registered on the kernel. Surfacing this before any command
 * runs, not at some later dispatch, is what keeps "which class runs?"
 * deterministic.
 */
export class DuplicateCommandNameError extends ConsoleError
{
    public static override readonly displayName: string = "DuplicateCommandNameError";

    public override readonly code = "duplicate-command-name" as const;

    public readonly commandName: string;

    public constructor(commandName: string, firstSource: string, secondSource: string, options?: { cause?: unknown })
    {
        super(
            `Command name '${commandName}' is declared more than once: by '${firstSource}' and '${secondSource}'. ` +
            `Every command name must be unique — rename one of them.`,
            options
        );
        this.name = "DuplicateCommandNameError";
        this.commandName = commandName;
    }
}
