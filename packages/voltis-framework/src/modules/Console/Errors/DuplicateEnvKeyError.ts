import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when `EnvFileEditor.set()` finds the same key declared more
 * than once. Dotenv loaders resolve duplicates last-wins, so "edit the
 * key" is ambiguous — the editor refuses to guess which occurrence the
 * operator means and asks them to de-duplicate first.
 */
export class DuplicateEnvKeyError extends ConsoleError
{
    public static override readonly displayName: string = "DuplicateEnvKeyError";

    public override readonly code = "duplicate-env-key" as const;

    public readonly key: string;

    public constructor(key: string, filePath: string, options?: { cause?: unknown })
    {
        super(
            `The key '${key}' appears more than once in '${filePath}'. ` +
            `Remove the duplicate line(s) so there is exactly one '${key}=' entry, then retry.`,
            options
        );
        this.name = "DuplicateEnvKeyError";
        this.key = key;
    }
}
