import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a string fails strict ISO 8601 parsing for the kind
 * of value being constructed (Instant, LocalDate, LocalTime,
 * LocalDateTime, or ZonedDateTime).
 *
 * The parser is deliberately strict — partial ISO forms like `"2024"`
 * or `"2024-W21"` are rejected at the boundary rather than silently
 * coerced. Userland callers that may receive arbitrary strings should
 * use the `try*` Result-returning variants (e.g.
 * `Instant.tryFromIso(s)`) so this exception only flows where parse
 * failure is genuinely unexpected.
 */
export class InvalidIsoStringError extends DateTimeError
{
    public static override readonly displayName: string = "InvalidIsoStringError";

    public override readonly code = "invalid-iso-string" as const;
    public readonly input: string;
    public readonly expected: string;

    public constructor(input: string, expected: string, reason?: string, options?: { cause?: unknown })
    {
        const reasonClause = reason !== undefined ? ` ${reason}` : "";
        super(
            `Input ${JSON.stringify(input)} is not a valid ${expected}.${reasonClause}`,
            options
        );
        this.name = "InvalidIsoStringError";
        this.input = input;
        this.expected = expected;
    }
}
