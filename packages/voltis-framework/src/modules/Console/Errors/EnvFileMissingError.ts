import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a key command needs to edit the project `.env` file and
 * it does not exist. The message carries the recovery steps so the
 * operator is never left guessing: copying the example file, and the
 * command's own way round the edit when it has one (`key:generate`'s
 * `--show`), which the command passes as `alternative`.
 */
export class EnvFileMissingError extends ConsoleError
{
    public static override readonly displayName: string = "EnvFileMissingError";

    public override readonly code = "env-file-missing" as const;

    public readonly filePath: string;

    public constructor(filePath: string, options?: { cause?: unknown; alternative?: string })
    {
        super(
            `No .env file found at '${filePath}'. ` +
            `Copy the example file first (cp .env.example .env)` +
            (options?.alternative !== undefined ? `, or ${options.alternative}.` : "."),
            options?.cause !== undefined ? { cause: options.cause } : undefined
        );
        this.name = "EnvFileMissingError";
        this.filePath = filePath;
    }
}
