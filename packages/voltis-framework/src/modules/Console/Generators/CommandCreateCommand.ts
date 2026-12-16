import { Generator } from "#voltis/modules/Console/Generators/Generator";
import { commandStub } from "#voltis/modules/Console/Generators/Stubs/commandStub";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";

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

    protected targetDirectory(): readonly string[]
    {
        return ["Interface", "Commands"];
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
        return {
            ...super.stubTokens(className, targetModuleName),
            commandName: this.deriveCommandName(className, targetModuleName),
        };
    }

    protected override nextSteps(className: string, targetModuleName: string | null): readonly string[]
    {
        return [`bun voltis ${this.deriveCommandName(className, targetModuleName)}`];
    }

    /**
     * `<module>:<kebab-name>` — the module segment is sanitised to
     * kebab characters because a directory name is not guaranteed to
     * be a clean identifier; the stub's `defineSignature(...)` must
     * always receive a valid literal command name.
     */
    private deriveCommandName(className: string, targetModuleName: string | null): string
    {
        const kebabName = this.deriveKebabName(className);

        if (targetModuleName === null)
        {
            return kebabName;
        }

        const moduleSegment = targetModuleName
            .split(/[^A-Za-z0-9]+/)
            .filter((part) => part.length > 0)
            .join("-")
            .toLowerCase();

        return `${moduleSegment}:${kebabName}`;
    }
}
