import { createCipheriv, createDecipheriv } from "node:crypto";
import { EncryptionDriver, type DecryptInput, type EncryptInput, type EncryptOutput } from "@voltis/modules/Encryption/Drivers/EncryptionDriver";
import { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";
import type { IvGenerator } from "@voltis/modules/Encryption/Internal/IvGenerator";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * The two GCM algorithm values this driver supports. Narrowed
 * from the full `EncryptionAlgorithm` union so the constructor's
 * type signature itself rejects non-GCM values at compile time —
 * the runtime guard in the constructor catches any `as`-cast
 * bypass, and the `createCipheriv` calls below can then drop
 * their string literal type assertions entirely.
 */
type AesGcmAlgorithm = typeof EncryptionAlgorithm.Aes256Gcm | typeof EncryptionAlgorithm.Aes128Gcm;

/**
 * AES-GCM driver. Single class parametric on key length, used for
 * both `aes-256-gcm` (32-byte key) and `aes-128-gcm` (16-byte key).
 * The framework module registers two instances, one per algorithm
 * value.
 *
 * **Encrypt**: hardcoded 16-byte (128-bit) auth tag (matches
 * NIST SP 800-38D's recommended setting). Tag length is the
 * authoritative source for `authTagLength` on the cipher creation.
 *
 * **Decrypt**: tag length is taken from the payload's actual tag
 * byte length (`input.tag.length`), not from any config value, but
 * **clamped at a NIST-mandated minimum of 12 bytes (96 bits)**. Any
 * old tag length in [12, 16] keeps decrypting forever, even if a
 * future Voltis version changes the encrypt default — this is the
 * format-config rotation safety rule applied to tag length. Below
 * 12 bytes the forgery probability per attempt exceeds 2⁻⁹⁶ and
 * the payload is rejected before the cipher sees it (NIST SP
 * 800-38D §5.2.1.2 mandates tlen ≥ 96 bits). The
 * `PayloadSerializer` enforces the same range at parse time as a
 * defence-in-depth structural check.
 *
 * **AAD discipline**: every encrypt call passes the AAD via
 * `cipher.setAAD(...)` before `update`. Every decrypt call does
 * the same. The framework's `EnvelopeFields.buildAad(...)` produces
 * the same bytes on both sides for a matching round-trip.
 *
 * Wraps any throw from the cipher's `final()` (the AEAD auth check)
 * into `TamperedPayloadError`. The native error message is preserved
 * as the `cause` for debugging — never surfaced in the user-facing
 * message, which is intentionally vague to avoid serving as an
 * authentication oracle.
 */
export class AesGcmDriver extends EncryptionDriver
{
    public static override readonly displayName: string = "AesGcmDriver";

    private static readonly ENCRYPT_AUTH_TAG_LENGTH_BYTES: number = 16;
    /**
     * NIST SP 800-38D §5.2.1.2 minimum tag length for AES-GCM (96
     * bits / 12 bytes). Decrypt rejects anything shorter — a 4-byte
     * tag would give ~2⁻³² forgery odds per attempt, and accepting
     * it would defeat the cipher's authentication entirely.
     *
     * The encrypt path produces 16-byte tags
     * (`ENCRYPT_AUTH_TAG_LENGTH_BYTES`); this floor is intentionally
     * lower to preserve the format-config rotation safety promise —
     * if a future minor version exposes tag-length tuning, old data
     * encoded under any in-range length keeps decrypting.
     */
    private static readonly MIN_AUTH_TAG_LENGTH_BYTES: number = 12;
    private static readonly IV_LENGTH_BYTES: number = 12;

    public override readonly algorithm: AesGcmAlgorithm;
    public override readonly keyLength: number;
    public override readonly ivLength: number = AesGcmDriver.IV_LENGTH_BYTES;

    private readonly ivGenerator: IvGenerator;

    public constructor(algorithm: AesGcmAlgorithm, keyLength: 16 | 32, ivGenerator: IvGenerator)
    {
        super();

        // Runtime guard against `as`-cast bypasses of the narrowed
        // parameter type. Failing loud at construction is materially
        // better than the alternatives: passing a non-GCM algorithm
        // (e.g. aes-256-cbc) to `createCipheriv` either raises an
        // obscure native error with no framework context, or — worse
        // — silently constructs a non-AEAD cipher where the
        // subsequent `setAuthTag` / `getAuthTag` calls fail in
        // confusing ways. The compile-time type narrowing handles
        // the common path; this guard closes the cast-bypass edge.
        if (algorithm !== EncryptionAlgorithm.Aes256Gcm && algorithm !== EncryptionAlgorithm.Aes128Gcm)
        {
            throw new Error(
                `AesGcmDriver: algorithm must be '${EncryptionAlgorithm.Aes256Gcm}' or ` +
                `'${EncryptionAlgorithm.Aes128Gcm}', got '${algorithm as string}'.`
            );
        }

        this.algorithm = algorithm;
        this.keyLength = keyLength;
        this.ivGenerator = ivGenerator;
    }

    public override async encrypt(input: EncryptInput): Promise<EncryptOutput>
    {
        // Counter-based 96-bit IV from the shared per-process
        // generator. Uniqueness is mathematically guaranteed
        // within the process — see IvGenerator's JSDoc.
        const iv = this.ivGenerator.next(AesGcmDriver.IV_LENGTH_BYTES);

        const cipher = createCipheriv(
            this.algorithm,
            input.derivedKey,
            iv,
            { authTagLength: AesGcmDriver.ENCRYPT_AUTH_TAG_LENGTH_BYTES }
        );

        // setAAD must precede the first update. plaintextLength is
        // optional but documented as a perf hint for GCM under
        // `node:crypto` — pass it for cleanliness.
        cipher.setAAD(input.aad, { plaintextLength: input.plaintext.length });

        const ciphertext = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);
        const tag = cipher.getAuthTag();

        return { iv, ciphertext, tag };
    }

    public override async decrypt(input: DecryptInput): Promise<Buffer>
    {
        if (input.tag === undefined)
        {
            // The serializer guarantees AEAD payloads carry a tag,
            // so this branch is defensive — a programmer error in
            // the manager would surface here rather than as a
            // confusing native throw from the cipher.
            throw new TamperedPayloadError(this.algorithm);
        }

        // Reject truncated tags before they reach the cipher. NIST
        // SP 800-38D §5.2.1.2 mandates tlen ≥ 96 bits for AES-GCM;
        // accepting a forged 4-byte tag would give an attacker
        // ~2⁻³² forgery odds per attempt instead of 2⁻¹²⁸. The
        // `PayloadSerializer` runs the same check at parse time as
        // structural defense in depth; this driver-side check is
        // the backstop in case a payload is constructed through
        // manager internals without going through `decode`.
        //
        // No `cause` is set on the throw — that's the test-visible
        // signal that the rejection came from the length floor, not
        // from the cipher's own auth-tag verification.
        if (input.tag.length < AesGcmDriver.MIN_AUTH_TAG_LENGTH_BYTES)
        {
            throw new TamperedPayloadError(this.algorithm);
        }

        // Tag length comes from the payload, not config. See class
        // JSDoc on the format-config rotation safety rule.
        const decipher = createDecipheriv(
            this.algorithm,
            input.derivedKey,
            input.iv,
            { authTagLength: input.tag.length }
        );

        decipher.setAAD(input.aad, { plaintextLength: input.ciphertext.length });
        decipher.setAuthTag(input.tag);

        try
        {
            return Buffer.concat([decipher.update(input.ciphertext), decipher.final()]);
        }
        catch (cause)
        {
            throw new TamperedPayloadError(this.algorithm, { cause });
        }
    }
}
