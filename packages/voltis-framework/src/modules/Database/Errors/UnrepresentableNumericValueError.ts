import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown while decoding a result cell when a numeric value cannot be
 * represented as the decode the query declared — a `count()`,
 * `rowNumber()`, `rank()` or `.asNumber()` cell past the safe-integer
 * ceiling, an `.asBigInt()` cell that is not integral, a vector text
 * form that does not parse. The sibling of
 * `UnrepresentableTemporalValueError`: failing loud is the point, and
 * silently bending the value into a nearby representable one is
 * exactly the corruption the guarded decodes exist to prevent. The
 * query rejects; the connection survives — the decode runs in the
 * assembler after the driver has delivered the rows, so inside a
 * stream the cursor is closed and the connection passes its
 * usability probe before it goes back to the pool.
 *
 * The offending text is echoed (capped) deliberately: it is a RESULT
 * value formatted by the server for a numeric type — a bounded
 * vocabulary of digits, signs and brackets, not user-supplied free
 * text — and naming it is the only way the error can say what was
 * unrepresentable. The family's "no parameter values in messages"
 * redaction invariant is about bound parameters and is not weakened
 * here.
 */
export class UnrepresentableNumericValueError extends DatabaseError
{
    public static override readonly displayName: string = "UnrepresentableNumericValueError";

    public override readonly code = "database-unrepresentable-numeric-value" as const;

    /** The decode the query declared for the cell, e.g. `number`, `bigint`, `vector`. */
    public readonly declaredDecode: string;

    public constructor(declaredDecode: string, rawValueText: string, options?: { cause?: unknown })
    {
        const cappedText = rawValueText.length > 64 ? `${rawValueText.slice(0, 64)}…` : rawValueText;

        super(
            `A numeric result value cannot be represented as the declared '${declaredDecode}' decode: received ` +
            `'${cappedText}'. Read the cell undecoded to receive its exact text form, or constrain the data or ` +
            `the expression to the representable domain.`,
            options
        );
        this.name = "UnrepresentableNumericValueError";
        this.declaredDecode = declaredDecode;
    }
}
