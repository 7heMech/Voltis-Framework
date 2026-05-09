/**
 * Returned by `v.ref(path)`. A `FieldReference` carries a dot-notation path
 * that, at validation time, is resolved against the root data the schema
 * is validating. Comparison-style rules (`equalTo`, `greaterThan`,
 * `after`, etc.) accept either a literal value or a `FieldReference` —
 * the rule resolves the reference and uses the resolved value as its
 * comparand.
 *
 * The `voltisFieldReference` brand is the runtime discriminator used by
 * `isFieldReference` so rules can distinguish a reference from any
 * literal value the caller might pass.
 */
export class FieldReference<TargetType = unknown>
{
    public readonly voltisFieldReference: true = true;
    public readonly path: string;

    public constructor(path: string)
    {
        this.path = path;
    }

    // Phantom marker to keep the TargetType generic from being erased,
    // mirroring the FieldValidator phantom-marker convention. Type-only,
    // never emitted as JS.
    public declare readonly voltisTargetType: TargetType;
}

export function isFieldReference(value: unknown): value is FieldReference
{
    return typeof value === "object"
        && value !== null
        && (value as { voltisFieldReference?: unknown }).voltisFieldReference === true;
}
