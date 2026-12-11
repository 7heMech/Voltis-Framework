import type {
    CommandManifestCommand,
    CommandManifestFile,
} from "#voltis/modules/Console/Manifest/CommandManifestEntry";
import { ArgumentKind, type SignatureGrammarView } from "#voltis/modules/Console/Signature/SignatureDefinitions";

/**
 * The in-memory view over a compiled command manifest: name lookups
 * for dispatch, the flat command list for `voltis list`, and grammar
 * views for help/parsing — all without loading a single command class.
 */
export class CommandManifest
{
    public static readonly displayName: string = "CommandManifest";

    private readonly commandsByName: ReadonlyMap<string, CommandManifestCommand>;

    public constructor(manifestFile: CommandManifestFile)
    {
        const commandsByName = new Map<string, CommandManifestCommand>();

        for (const entry of manifestFile.entries)
        {
            for (const command of entry.commands)
            {
                commandsByName.set(command.commandName, command);
            }
        }

        this.commandsByName = commandsByName;
    }

    public static empty(): CommandManifest
    {
        return new CommandManifest({ schemaVersion: 0, basePath: "", entries: [] });
    }

    public findByName(commandName: string): CommandManifestCommand | null
    {
        return this.commandsByName.get(commandName) ?? null;
    }

    public allCommands(): readonly CommandManifestCommand[]
    {
        return [...this.commandsByName.values()];
    }

    public commandNames(): readonly string[]
    {
        return [...this.commandsByName.keys()];
    }

    /**
     * Rebuilds the structural grammar surface the parser and help
     * composer read, straight from the serialised manifest entry.
     */
    public static grammarViewFor(command: CommandManifestCommand): SignatureGrammarView
    {
        return {
            commandName: command.commandName,
            argumentDefinitions: command.signature.arguments.map((argument) => ({
                name: argument.name,
                kind: argument.kind === ArgumentKind.Array ? ArgumentKind.Array : ArgumentKind.Single,
                required: argument.required,
                defaultValue: argument.defaultValue,
                description: argument.description,
            })),
            optionDefinitions: command.signature.options.map((option) => ({
                name: option.name,
                shortcut: option.shortcut,
                takesValue: option.takesValue,
                array: option.array,
                required: option.required,
                defaultValue: option.defaultValue,
                description: option.description,
            })),
        };
    }
}
