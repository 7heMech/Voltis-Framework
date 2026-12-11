import type { CommandManifestCommand } from "#voltis/modules/Console/Manifest/CommandManifestEntry";
import type { CommandClass } from "#voltis/modules/Console/Types/CommandClass";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

/**
 * Turns a manifest entry into a real command class through the
 * container's single hardened constructor-loading path — compiled
 * class registry by identity in production, containment-guarded
 * dynamic import in development. Loading happens only at dispatch
 * time; listing and help never come through here.
 *
 * Both sanity checks guard against a stale manifest (the class moved
 * or its declaration changed since extraction) and fail loud with the
 * recompile remedy rather than dispatching the wrong grammar.
 */
export class CommandClassLoader
{
    public static readonly displayName: string = "CommandClassLoader";

    private readonly serviceContainer: ServiceContainer;

    public constructor(serviceContainer: ServiceContainer)
    {
        this.serviceContainer = serviceContainer;
    }

    public async load(manifestCommand: CommandManifestCommand): Promise<CommandClass>
    {
        const loadedConstructor = await this.serviceContainer.loadConstructorByClassKey(manifestCommand.classKey);
        const commandClass = loadedConstructor as unknown as CommandClass;

        if (commandClass.signature === undefined)
        {
            throw new Error(
                `Class '${manifestCommand.className}' (${manifestCommand.classKey}) no longer declares a ` +
                `'static signature' — the command manifest is stale. Delete ` +
                `'storage/framework/cache/command-manifest.json' or re-run the command to regenerate it.`
            );
        }

        if (commandClass.signature.commandName !== manifestCommand.commandName)
        {
            throw new Error(
                `Class '${manifestCommand.className}' now declares command name ` +
                `'${commandClass.signature.commandName}' but the manifest recorded '${manifestCommand.commandName}' — ` +
                `the command manifest is stale. Delete 'storage/framework/cache/command-manifest.json' ` +
                `or re-run the command to regenerate it.`
            );
        }

        return commandClass;
    }
}
