import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a `{ format }` option supplied to a validator, or a
 * `.format(token, ...)` call on a datetime primitive, contains a
 * token the framework does not recognise — or an unterminated
 * single-quoted literal.
 *
 * The full token grammar is defined and validated by
 * `DateTime/Internal/FormatTokens.ts`. The framework owns this
 * surface: tokens are checked by Voltis before any format string
 * reaches the underlying engine (Luxon today, TC39 Temporal
 * later), so the grammar does not silently shift with engine
 * upgrades.
 *
 * `InvalidFormatError` strictly signals a *grammar* mistake — a
 * schema author bug. It is **not** raised for input that fails to
 * match a well-formed format; that case is a routine validation
 * outcome and is reported via `null` / field rejection instead.
 */
export class InvalidFormatError extends DateTimeError
{
    public static override readonly displayName: string = "InvalidFormatError";

    public override readonly code = "invalid-format" as const;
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
