import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import type { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Thrown when authentication fails during decryption — the AEAD
 * cipher's auth tag did not verify, or the CBC driver's HMAC did
 * not match. Equivalent to "the data, AAD, key, or any field
 * embedded in the auth-tag computation has been changed since the
 * payload was produced".
 *
 * The message is deliberately vague about *which* part failed.
 * Surfacing the specific failure (ciphertext vs AAD vs IV vs version
 * field) would create a discriminating oracle that helps an attacker
 * narrow down what they tampered with. Callers debugging legitimate
 * AAD mismatches need to check their own call sites.
 *
 * Causes (most-likely-first):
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
            `Encrypted payload failed authentication. The ciphertext, AAD, or another ` +
            `authenticated envelope field has changed since the payload was produced ` +
            `(cipher: ${algorithm}). Most commonly: a mismatched 'aad' option between ` +
            `encrypt and decrypt, or a missing 'forPurpose' on one side. The error does ` +
            `not name the offending field by design — that information would help an ` +
            `attacker.`,
            options
        );
        this.name = "TamperedPayloadError";
        this.algorithm = algorithm;
    }
}
