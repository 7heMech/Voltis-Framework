import { DateTimeError } from "#voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown when a string fails strict parsing as an RFC 7231 §7.1.1.1
 * HTTP-date header value — i.e. it does not match any of the three
 * accepted wire formats (`IMF-fixdate`, `RFC 850`, or `asctime`), or
 * the day-of-month / clock fields fall outside their calendar/clock
 * ranges.
 *
 * Distinct from {@link InvalidIsoStringError} because HTTP-date is
 * deliberately not ISO 8601 — RFC 7231 contrasts the two — and the
 * error families flow through different validation surfaces (HTTP
 * request headers vs userland ISO inputs). Both extend
 * {@link DateTimeError} so a userland catch-all
 * `{ exceptions: [DateTimeError], handler: ... }` matches either via
 * prototype-chain dispatch.
 *
 * Returned from {@link Instant.tryFromHttpDate} / thrown from
 * {@link Instant.fromHttpDate}. The framework's HTTP module surfaces
 * an error of this type when reading caller-supplied date headers
 * (`Date`, `Last-Modified`, `If-Modified-Since`, `If-Unmodified-Since`)
 * so the handler can map the failure to a 400 Bad Request rather than
 * a 500.
 */
export class InvalidHttpDateError extends DateTimeError
{
    public static override readonly displayName: string = "InvalidHttpDateError";

    public override readonly code = "invalid-http-date" as const;
    public readonly input: string;

    public constructor(input: string, reason?: string, options?: { cause?: unknown })
    {
        const reasonClause = reason !== undefined ? ` ${reason}` : "";
        super(
            `Input ${JSON.stringify(input)} is not a valid RFC 7231 HTTP-date (IMF-fixdate, RFC 850, or asctime).${reasonClause}`,
            options
        );
        this.name = "InvalidHttpDateError";
        this.input = input;
    }
}
