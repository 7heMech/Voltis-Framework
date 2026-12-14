import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown at boot when a required `console.*` config key is absent.
 * Every `config/*.ts` file is part of the app contract — a missing
 * `config/console.ts` is a deployment error, not a "defaults apply"
 * mode, exactly like every other framework config namespace.
 */
export class ConsoleConfigMissingError extends ConsoleError
{
    public static override readonly displayName: string = "ConsoleConfigMissingError";

    public override readonly code = "console-config-missing" as const;

    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Console config key '${missingKey}' is not set. ` +
            `The Console module reads from the userland 'config/console.ts' file (the 'console.*' namespace). ` +
            StarterConfigFile.whereToFind("console.ts"),
            options
        );
        this.name = "ConsoleConfigMissingError";
        this.missingKey = missingKey;
    }
}
