import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when `EnvFileEditor.set()` is given a key that is not a valid
 * env assignment key. Writing such a key would produce a line that
 * re-parses differently from what was asked — a key containing `=`
 * mutates into a different key/value split, one containing a newline
 * injects an extra line, and anything else the assignment grammar does
 * not recognise silently disappears from `has()`/`get()` and dotenv
 * loaders. The editor refuses up front instead of corrupting the file.
 */
export class InvalidEnvKeyError extends ConsoleError
{
    public static override readonly displayName: string = "InvalidEnvKeyError";

    public override readonly code = "invalid-env-key" as const;

    public readonly key: string;

    public constructor(key: string, filePath: string, options?: { cause?: unknown })
    {
        super(
            // JSON.stringify makes invisible characters (newlines, tabs,
            // NULs) visible in the diagnostic instead of corrupting it.
            `Cannot set the key ${JSON.stringify(key)} in '${filePath}': env keys must start with ` +
            `a letter or underscore and contain only letters, digits and underscores ` +
            `([A-Za-z_][A-Za-z0-9_]*).`,
            options
        );
        this.name = "InvalidEnvKeyError";
        this.key = key;
    }
}
