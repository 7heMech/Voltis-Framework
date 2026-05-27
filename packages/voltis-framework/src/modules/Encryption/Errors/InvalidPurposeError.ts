import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown when a `forPurpose(...)` value (or any direct caller of
 * `EnvelopeFields.buildAad`) supplies a purpose string that breaks
 * the AAD format's invariants. Currently the only invariant enforced
 * is "purpose strings must not contain the AAD separator byte
 * (`\x00`)" — without this guarantee an attacker (or careless
 * caller) controlling a purpose value could shift bytes across the
 * purpose / user-AAD boundary and forge an AAD that's byte-equal to
 * a different (purpose, userAad) pair, defeating the boundary-shift
 * defence the separator exists to provide.
 *
 * Concrete collision the guard prevents:
 *
 *   buildAad(v=1, purpose="foo",    userAad="\x00bar")  →  v1\x00foo\x00\x00bar
 *   buildAad(v=1, purpose="foo\x00", userAad="bar")     →  v1\x00foo\x00\x00bar  ← same bytes
 *
 * With the guard, the second call throws before any cipher sees the
 * AAD.
 *
 * This is a programmer-error class — purpose strings should be
 * developer-chosen constants (`"email-verification"`, `"session"`),
 * not values pieced together from runtime input. The error fires
 * loud at the call site so the bug is fixed at the source.
 *
 * `reason` is one of a small set of stable strings so consumers can
 * branch:
 *   - `"contains-null-byte"` — purpose contains `\x00`
 *
 * The set is currently single-valued but kept as a `reason` field
 * (rather than a hardcoded message) so future purpose-validation
 * rules ship without renaming the error class.
 */
export class InvalidPurposeError extends EncryptionError
{
    public static override readonly displayName: string = "InvalidPurposeError";

    public override readonly code = "encryption-invalid-purpose" as const;
    public readonly reason: string;

    public constructor(reason: string, options?: { cause?: unknown })
    {
        super(
            `Invalid purpose: ${reason}. Purpose strings must be developer-chosen ` +
            `constants and must not contain the AAD separator byte (\\x00) — embedding ` +
            `it would defeat the boundary-shift defense the separator provides.`,
            options
        );
        this.name = "InvalidPurposeError";
        this.reason = reason;
    }
}
