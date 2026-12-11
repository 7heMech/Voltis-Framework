import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a generator cannot derive a valid TypeScript class name
 * from the supplied name argument. Failing loud beats writing a file
 * that will not compile.
 */
export class InvalidGeneratorNameError extends ConsoleError
{
    public static override readonly displayName: string = "InvalidGeneratorNameError";

    public override readonly code = "invalid-generator-name" as const;

    public constructor(rawName: string, options?: { cause?: unknown; guidance?: string })
    {
        super(
            `Cannot derive a class name from '${rawName}'. ` +
            (options?.guidance ??
                "Use letters, digits, dashes, or underscores, starting with a letter " +
                "(e.g. 'SendEmails' or 'send-emails')."),
            options
        );
        this.name = "InvalidGeneratorNameError";
    }
}
