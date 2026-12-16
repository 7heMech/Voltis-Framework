import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a command signature is authored incorrectly — duplicate
 * field names, a positional argument declared after the array argument,
 * a multi-character shortcut, a shortcut colliding with a global flag,
 * or (from the static manifest extractor) a `defineSignature(...)` call
 * chain built from non-literal arguments.
 *
 * These are authoring mistakes, so the error always fires loud at
 * declaration or extraction time — never silently at parse time.
 */
export class InvalidSignatureDefinitionError extends ConsoleError
{
    public static override readonly displayName: string = "InvalidSignatureDefinitionError";

    public override readonly code = "invalid-signature-definition" as const;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "InvalidSignatureDefinitionError";
    }
}
