import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a generator's target file already exists and `--force`
 * was not passed — silently overwriting someone's code is never an
 * acceptable default.
 */
export class GeneratorTargetExistsError extends ConsoleError
{
    public static override readonly displayName: string = "GeneratorTargetExistsError";

    public override readonly code = "generator-target-exists" as const;

    public readonly targetPath: string;

    public constructor(targetPath: string, options?: { cause?: unknown })
    {
        super(
            `'${targetPath}' already exists. Pass --force to overwrite it.`,
            options
        );
        this.name = "GeneratorTargetExistsError";
        this.targetPath = targetPath;
    }
}
