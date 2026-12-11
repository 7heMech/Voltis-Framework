import { DateTimeError } from "#voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Carried inside a `Result.error` returned by `LuxonAdapter.tryParseWithFormat`
 * when a user-supplied input string fails to match an otherwise valid Voltis
 * format. Distinct from {@link InvalidFormatError}, which signals a *grammar*
 * problem in the format string itself (a schema author's mistake).
 *
 * `FormatInputMismatchError` is a routine validation outcome — it fires every
 * time someone submits `"hello"` for a date field. It is never thrown by the
 * adapter; it lives only inside `Result.error` and is surfaced to userland
 * via the framework's standard validation failure path (the field rejecting
 * the input). It exists as a typed error so:
 *
 *   - The Result return is self-documenting at the type level.
 *   - The underlying parse reason (Luxon's `invalidExplanation` or a
 *     Voltis-owned summary) is captured for diagnostics rather than dropped.
 *   - Userland that wants to catch the whole module's error family via
 *     `{ exceptions: [DateTimeError], handler: ... }` picks this up too,
 *     should it ever be unwrapped and re-thrown.
 */
export class FormatInputMismatchError extends DateTimeError
{
    public static override readonly displayName: string = "FormatInputMismatchError";

    public override readonly code = "format-input-mismatch" as const;
    public readonly input: string;
    public readonly format: string;
    public readonly reason: string | null;

    public constructor(input: string, format: string, reason: string | null, options?: { cause?: unknown })
    {
        const reasonClause = reason !== null ? ` ${reason}` : "";
        super(
            `Input ${JSON.stringify(input)} does not match format ${JSON.stringify(format)}.${reasonClause}`,
            options
        );
        this.name = "FormatInputMismatchError";
        this.input = input;
        this.format = format;
        this.reason = reason;
    }
}
