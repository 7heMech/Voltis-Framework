import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a `{ format }` option supplied to a validator or to a
 * `.format(token, ...)` call contains a token the framework does not
 * recognise.
 *
 * The supported Voltis token grammar is documented in
 * `DateTime/Internal/FormatTokens.ts`. The grammar is currently
 * Luxon-compatible but owned by the framework — the surface is
 * defined here, not by whatever Luxon happens to support today.
 */
export class InvalidFormatError extends DateTimeError
{
    public static override readonly displayName: string = "InvalidFormatError";

    public readonly code: string = "invalid-format";
    public readonly format: string;

    public constructor(format: string, reason?: string, options?: { cause?: unknown })
    {
        const reasonClause = reason !== undefined ? ` ${reason}` : "";
        super(
            `Format string ${JSON.stringify(format)} is not a valid Voltis datetime format.${reasonClause}`,
            options
        );
        this.name = "InvalidFormatError";
        this.format = format;
    }
}
