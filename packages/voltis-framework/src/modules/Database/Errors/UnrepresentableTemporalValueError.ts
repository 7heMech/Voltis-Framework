import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown while reading a row when a temporal column value cannot be
 * represented by the framework's datetime primitives — Postgres's
 * `infinity` / `-infinity` specials, BC dates (the primitives' domain
 * starts at year 1), or a text form outside the pinned `datestyle=ISO`
 * session contract. Failing loud is the point: silently bending the
 * value into a nearby representable one is exactly the corruption the
 * pinned type map exists to prevent. The query rejects; the
 * connection survives a plain query — inside a stream it does not:
 * the value fails in the driver's own type parser mid-batch, which
 * leaves the client unqueryable, so the connection is evicted and
 * the pool heals.
 *
 * The offending text is echoed (capped) deliberately: it is a
 * server-formatted temporal literal for a temporal OID — a bounded
 * vocabulary, not user-supplied free text — and naming it is the only
 * way the error can say what was unrepresentable. This is a RESULT
 * value; the family's "no parameter values in messages" redaction
 * invariant is about bound parameters and is not weakened here.
 */
export class UnrepresentableTemporalValueError extends DatabaseError
{
    public static override readonly displayName: string = "UnrepresentableTemporalValueError";

    public override readonly code = "database-temporal-unrepresentable" as const;

    /** The Postgres type whose value could not be represented, e.g. `date`. */
    public readonly postgresTypeName: string;

    public constructor(postgresTypeName: string, rawText: string, options?: { cause?: unknown })
    {
        const cappedText = rawText.length > 64 ? `${rawText.slice(0, 64)}…` : rawText;

        super(
            `A Postgres '${postgresTypeName}' value cannot be represented by the framework's datetime ` +
            `primitives: received '${cappedText}'. The representable domain starts at year 1 and excludes ` +
            `the 'infinity' specials. Cast the column (for example ::text) to read the raw form, or ` +
            `constrain the stored data to the representable domain.`,
            options
        );
        this.name = "UnrepresentableTemporalValueError";
        this.postgresTypeName = postgresTypeName;
    }
}
