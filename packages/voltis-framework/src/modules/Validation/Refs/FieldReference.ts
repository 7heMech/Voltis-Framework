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

/**
 * Discriminate a `FieldReference` from any literal value passed to a
 * comparison rule.
 *
 * The brand check uses `Object.hasOwn` rather than a plain property
 * read so the lookup never traverses the prototype chain. If anything
 * upstream of the validator (a buggy deep-merge in a dependency, a
 * `target[userControlledKey] = value` sink in app code, etc.) had
 * polluted `Object.prototype` with `voltisFieldReference = true`,
 * every plain object would otherwise satisfy this check —
 * `walkPath(context.rootData, input.path)` would then read `path` as
 * `undefined` (because real references never have `path` on
 * `Object.prototype`), and `undefined.split(".")` would crash every
 * validation request with a `TypeError`. Reading only own properties
 * removes that whole class of crash regardless of what upstream code
 * has done to the prototype.
 *
 * The fix is defence-in-depth — spec-compliant `JSON.parse` does not
 * itself pollute `Object.prototype` via `__proto__` keys (they
 * become own properties of the parsed result) — but the validator
 * has no insight into what other code in the host application has
 * touched, and the brand check is the right place to seal the
 * boundary.
 */
export function isFieldReference(value: unknown): value is FieldReference
{
    return typeof value === "object"
        && value !== null
        && Object.hasOwn(value, "voltisFieldReference")
        && (value as { voltisFieldReference?: unknown }).voltisFieldReference === true;
}
