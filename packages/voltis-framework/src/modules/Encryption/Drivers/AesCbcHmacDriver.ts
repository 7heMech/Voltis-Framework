import { createCipheriv, createDecipheriv, createHmac } from "node:crypto";
import { EncryptionDriver, type DecryptInput, type EncryptInput, type EncryptOutput } from "@voltis/modules/Encryption/Drivers/EncryptionDriver";
import { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";
import { ConstantTime } from "@voltis/modules/Encryption/Internal/ConstantTime";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { CbcHmacAlgorithm } from "@voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";
import type { AesCbcHmacConfig } from "@voltis/modules/Encryption/Config/EncryptionConfig";

/**
 * AES-256-CBC with explicit HMAC authentication (encrypt-then-MAC).
 * Legacy tier — provided for interop with older systems and any
 * pre-existing CBC-encrypted data; no new design should reach for
 * it. AEAD ciphers (GCM, ChaCha20-Poly1305) are strictly better
 * for new work.
 *
 * **Key derivation**: the driver receives one 32-byte top-level
 * `derivedKey` from the manager (HKDF'd from the root APP_KEY for
 * the chosen purpose). Internally, it derives two sub-keys via two
 * additional HKDF calls with distinct info strings:
 *
 *   - AES key:  HKDF(topLevel, info=`"voltis.encryption.cbc.aes"`, length=32)
 *   - HMAC key: HKDF(topLevel, info=`"voltis.encryption.cbc.hmac.<algorithm>"`, length=blockSize)
 *
 * The HMAC info string includes the algorithm name so a future
 * re-derivation under a different HMAC choice does not collide
 * with the SHA-256 sub-key. HMAC key length matches the HMAC's
 * underlying hash block size (64 bytes for SHA-256, 128 bytes for
 * SHA-384, 128 bytes for SHA-512 — SHA-384 and SHA-512 share the
 * 1024-bit Merkle–Damgård block) — the optimal size before HMAC's
 * internal hash-down step kicks in per RFC 2104.
 *
 * Note: these are **block sizes**, not hash output sizes. The
 * output sizes (32 / 48 / 64) are what the `mac` envelope field
 * carries; the key length is the bigger block-size figure. The
 * implementation in `hmacKeyLengthBytes` returns the values listed
 * here — JSDoc and code are kept in sync deliberately because the
 * length is a wire-format-adjacent property (changing it would
 * silently produce different derived HMAC keys and break decrypt
 * compatibility across versions).
 *
 * **IV**: 16 random bytes generated via `Hasher.randomBytes(16)`.
 * CBC's IV requirement is unpredictability, not just uniqueness
 * (an attacker who can predict the next IV before submitting
 * plaintext can mount chosen-plaintext attacks), so pure random
 * is correct here — counter-based IVs are the WRONG choice for
 * CBC.
 *
 * **Encrypt**: reads `config.hmac` to choose the HMAC algorithm for
 * new payloads. The chosen value is written into the envelope as
 * `mac_alg` so decrypt can reconstruct the verification path
 * without consulting config. HMAC is computed over
 * `mac_alg || iv || ciphertext || aad` — `mac_alg` is included so
 * tampering with the envelope's `mac_alg` field is detected.
 *
 * **Decrypt**: reads `mac_alg` from the payload (`input.macAlgorithm`)
 * — NEVER from config. Verifies the HMAC (timing-safe) BEFORE
 * attempting any decryption. HMAC failure → `TamperedPayloadError`
 * with no CBC decryption attempted. This is the encrypt-then-MAC
 * verify-then-decrypt order that closes the Lucky13 / POODLE
 * attack class.
 */
export class AesCbcHmacDriver extends EncryptionDriver
{
    public static override readonly displayName: string = "AesCbcHmacDriver";

    private static readonly KEY_LENGTH_BYTES: number = 32;
    private static readonly IV_LENGTH_BYTES: number = 16;
    private static readonly AES_SUB_KEY_LENGTH_BYTES: number = 32;
    private static readonly AES_SUB_KEY_INFO: string = "voltis.encryption.cbc.aes";
    private static readonly HMAC_SUB_KEY_INFO_PREFIX: string = "voltis.encryption.cbc.hmac.";

    public override readonly algorithm: EncryptionAlgorithm = EncryptionAlgorithm.Aes256Cbc;
    public override readonly keyLength: number = AesCbcHmacDriver.KEY_LENGTH_BYTES;
    public override readonly ivLength: number = AesCbcHmacDriver.IV_LENGTH_BYTES;

    private readonly defaultHmacAlgorithm: CbcHmacAlgorithm;

    public constructor(config: AesCbcHmacConfig)
    {
        super();
        this.defaultHmacAlgorithm = config.hmac;
    }

    public override async encrypt(input: EncryptInput): Promise<EncryptOutput>
    {
        const macAlgorithm = this.defaultHmacAlgorithm;
        const { aesKey, hmacKey } = this.deriveSubKeys(input.derivedKey, macAlgorithm);

        // CBC requires unpredictable IVs — pure random, not the
        // counter-based IvGenerator used for AEAD modes. The IV
        // lives in the envelope's `iv` field, same shape as AEAD.
        const iv = Hasher.randomBytes(AesCbcHmacDriver.IV_LENGTH_BYTES);

        const cipher = createCipheriv("aes-256-cbc", aesKey, iv);
        const ciphertext = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);

        const mac = this.computeMac(macAlgorithm, hmacKey, iv, ciphertext, input.aad);

        return {
            iv,
            ciphertext,
            mac,
            macAlgorithm,
        };
    }

    public override async decrypt(input: DecryptInput): Promise<Buffer>
    {
        if (input.mac === undefined || input.macAlgorithm === undefined)
        {
            // The serializer guarantees CBC payloads carry both
            // mac and mac_alg, so reaching here means a programmer
            // bug in the manager. Throwing tampered is the right
            // visible shape — same effect either way.
            throw new TamperedPayloadError(this.algorithm);
        }

        const macAlgorithm = input.macAlgorithm;
        const { aesKey, hmacKey } = this.deriveSubKeys(input.derivedKey, macAlgorithm);

        const expectedMac = this.computeMac(macAlgorithm, hmacKey, input.iv, input.ciphertext, input.aad);
        if (ConstantTime.equal(expectedMac, input.mac) === false)
        {
            throw new TamperedPayloadError(this.algorithm);
        }

        // HMAC verified — only now is it safe to decrypt.
        try
        {
            const decipher = createDecipheriv("aes-256-cbc", aesKey, input.iv);
            return Buffer.concat([decipher.update(input.ciphertext), decipher.final()]);
        }
        catch (cause)
        {
            // CBC padding errors fall here. The HMAC check passed
            // (the data hasn't been tampered with externally), so
            // this almost certainly indicates a programmer bug
            // (mismatched key derivation, wrong AAD inside the
            // module, etc.). Still surface as TamperedPayload so
            // the failure mode is unified — the cause is preserved
            // for debugging.
            throw new TamperedPayloadError(this.algorithm, { cause });
        }
    }

    /**
     * Derive AES and HMAC sub-keys from the top-level HKDF'd key.
     * Two further HKDF calls with distinct info strings produce
     * cryptographically independent sub-keys from the same input.
     */
    private deriveSubKeys(topLevel: Buffer, hmacAlgorithm: CbcHmacAlgorithm): { aesKey: Buffer; hmacKey: Buffer }
    {
        const aesKey = Hasher.hkdf(
            topLevel,
            AesCbcHmacDriver.AES_SUB_KEY_INFO,
            AesCbcHmacDriver.AES_SUB_KEY_LENGTH_BYTES,
            { hash: DigestAlgorithm.Sha256 }
        );

        const hmacInfo = `${AesCbcHmacDriver.HMAC_SUB_KEY_INFO_PREFIX}${hmacAlgorithm}`;
        const hmacKeyLength = this.hmacKeyLengthBytes(hmacAlgorithm);
        const hmacKey = Hasher.hkdf(
            topLevel,
            hmacInfo,
            hmacKeyLength,
            { hash: DigestAlgorithm.Sha256 }
        );

        return { aesKey, hmacKey };
    }

    /**
     * HMAC over `mac_alg-bytes || iv || ciphertext || aad`. Same
     * function for both encrypt (produce) and decrypt (verify), so
     * any future change to the input layout lands in one place.
     */
    private computeMac(
        macAlgorithm: CbcHmacAlgorithm,
        hmacKey: Buffer,
        iv: Buffer,
        ciphertext: Buffer,
        aad: Buffer
    ): Buffer
    {
        const macAlgBytes = Buffer.from(macAlgorithm, "utf8");
        const hmac = createHmac(macAlgorithm, hmacKey);
        hmac.update(macAlgBytes);
        hmac.update(iv);
        hmac.update(ciphertext);
        hmac.update(aad);
        return hmac.digest();
    }

    /**
     * Optimal HMAC key length is the **block size** of the underlying
     * hash function — NOT the hash output size. Keys longer than the
     * block size are hashed down to the output size by HMAC's
     * standard preprocessing (RFC 2104 §2), so picking exactly the
     * block size gives full effective entropy without waste.
     *
     * Block sizes (this is what the method returns):
     *   - SHA-256: 64 bytes (512-bit Merkle–Damgård block)
     *   - SHA-384: 128 bytes (1024-bit block, shared with SHA-512)
     *   - SHA-512: 128 bytes (1024-bit block)
     *
     * Don't confuse with hash output sizes (32 / 48 / 64) — those
     * are what the `mac` envelope field carries, not what HMAC's
     * key wants.
     *
     * The class-level JSDoc lists these same values. Keep them
     * synchronised — the length is a derived-key-identity property
     * and changing it silently breaks cross-version decrypt
     * compatibility.
     */
    private hmacKeyLengthBytes(macAlgorithm: CbcHmacAlgorithm): number
    {
        switch (macAlgorithm)
        {
            case CbcHmacAlgorithm.Sha256:
                return 64;
            case CbcHmacAlgorithm.Sha384:
                return 128;
            case CbcHmacAlgorithm.Sha512:
                return 128;
        }
    }
}
