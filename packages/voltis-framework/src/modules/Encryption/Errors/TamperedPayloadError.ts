import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";
import type { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Thrown when authentication fails during decryption — the AEAD
 * cipher's auth tag did not verify, or the CBC driver's HMAC did
 * not match. Equivalent to "the data, AAD, key, or any field
 * embedded in the auth-tag computation has been changed since the
 * payload was produced".
 *
 * **What the runtime message names** (intentional, debugging aid):
 *   - The cipher algorithm — useful for incident-response logging.
 *   - The most common caller-side causes (`aad` and `forPurpose`
 *     mismatch between encrypt and decrypt sites).
 *
 * These are caller-supplied API options, not authenticated envelope
 * fields. Surfacing them gives an attacker nothing they didn't
 * already know from the public API surface, and they're genuinely
 * useful for developers debugging the most common legitimate cause
 * of this error (caller-side mistakes, not active attacks).
 *
 * **What the runtime message does NOT name** (the actual security
 * guarantee): WHICH specific tampering caused the failure. Every
 * authentication-failure path emits the same bytes — ciphertext
 * tampering, AAD tampering, IV tampering, and version-field
 * tampering all produce identical error messages. There is no
 * per-attempt discriminating oracle for an attacker to iterate
 * against. Surfacing the specific failure (e.g. "the MAC differs
 * but the ciphertext decoded cleanly") would create that oracle.
 *
 * Causes (most-likely-first), available here for developers reading
 * source rather than enumerated in every runtime message:
 *   1. AAD mismatch — caller passed different `aad` on encrypt vs
 *      decrypt, or omitted `aad` on one side.
 *   2. Purpose mismatch — caller used `forPurpose(...)` on one side
 *      but not the other.
 *   3. Active tampering — an attacker modified the payload in transit.
 *   4. Key-fingerprint collision — at 64 bits of kid this is
 *      mathematically negligible (~2⁻⁶⁴ per-pair), included for
 *      taxonomic completeness only.
 *
 * Carries `algorithm` so callers can log which cipher rejected the
 * payload — useful for narrowing down cause #1 vs #3 in incident
 * response.
 */
export class TamperedPayloadError extends EncryptionError
{
    public static override readonly displayName: string = "TamperedPayloadError";

    public override readonly code = "encryption-tampered-payload" as const;
    public readonly algorithm: EncryptionAlgorithm;

    public constructor(algorithm: EncryptionAlgorithm, options?: { cause?: unknown })
    {
        super(
            `Encrypted payload failed authentication (cipher: ${algorithm}). ` +
            `Most commonly a caller-side mismatch — verify that 'aad' and ` +
            `'forPurpose' match between the encrypt and decrypt sites.`,
            options
        );
        this.name = "TamperedPayloadError";
        this.algorithm = algorithm;
    }
}
