import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a key command needs to edit the project `.env` file and
 * it does not exist. The message carries the recovery steps so the
 * operator is never left guessing.
 */
export class EnvFileMissingError extends ConsoleError
{
    public static override readonly displayName: string = "EnvFileMissingError";

    public override readonly code = "env-file-missing" as const;

    public readonly filePath: string;

    public constructor(filePath: string, options?: { cause?: unknown })
    {
        super(
            `No .env file found at '${filePath}'. ` +
            `Copy the example file first (cp .env.example .env), ` +
            `or use --show to print a value without writing anything.`,
            options
        );
        this.name = "EnvFileMissingError";
        this.filePath = filePath;
    }
}
