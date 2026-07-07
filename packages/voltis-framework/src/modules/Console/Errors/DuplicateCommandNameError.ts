import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown at manifest compile time when two command classes declare the
 * same command name, or a userland command collides with a
 * framework-owned one. Surfacing this while extracting — not at some
 * later dispatch — is what keeps "which class runs?" deterministic.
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
