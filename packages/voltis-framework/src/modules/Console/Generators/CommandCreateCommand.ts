import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { commandStub } from "@voltis/modules/Console/Generators/Stubs/commandStub";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:command` — scaffolds a console command class into
 * `modules/<Module>/Interface/Commands/` (or the shared tree with
 * `--shared`). The generator that generates generators: its output is
 * itself auto-discovered by the command manifest on the next
 * invocation.
 */
export class CommandCreateCommand extends Generator
{
    public static override readonly displayName: string = "CommandCreateCommand";

    public static readonly signature = defineSignature("create:command")
        .argument("name", { description: "The command class name (e.g. SendEmails or send-emails)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .flag("shared", { description: "Target shared/Interface/Commands/ instead of a module" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a console command class.";

    protected artefactLabel(): string
    {
        return "Command";
    }

    protected classNameSuffix(): string
    {
        return "Command";
    }

    protected interfaceKind(): string
    {
        return "Commands";
    }

    protected stubTemplate(): string
    {
        return commandStub;
    }

    protected override supportsSharedTarget(): boolean
    {
        return true;
    }

    protected override stubTokens(className: string, targetModuleName: string | null): Readonly<Record<string, string>>
    {
        const kebabName = this.deriveKebabName(className);
        const commandName = targetModuleName === null
            ? kebabName
            : `${targetModuleName.toLowerCase()}:${kebabName}`;

        return {
            ...super.stubTokens(className, targetModuleName),
            commandName: commandName,
        };
    }

    protected override nextSteps(className: string, targetModuleName: string | null): readonly string[]
    {
        const kebabName = this.deriveKebabName(className);
        const commandName = targetModuleName === null
            ? kebabName
            : `${targetModuleName.toLowerCase()}:${kebabName}`;

        return [`bun voltis ${commandName}`];
    }
}
