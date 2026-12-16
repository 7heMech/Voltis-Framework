import { chacha20poly1305 } from "@noble/ciphers/chacha.js";

import { EncryptionDriver, type DecryptInput, type EncryptInput, type EncryptOutput } from "#voltis/modules/Encryption/Drivers/EncryptionDriver";
import { TamperedPayloadError } from "#voltis/modules/Encryption/Errors/TamperedPayloadError";
import type { IvGenerator } from "#voltis/modules/Encryption/Internal/IvGenerator";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * ChaCha20-Poly1305 driver. Backed by `@noble/ciphers` (pure-JS
 * implementation) rather than `node:crypto`, because Bun's
 * BoringSSL build does not currently expose
 * `createCipheriv('chacha20-poly1305', ...)`. Using noble means
 * this driver works identically across every runtime the framework
 * targets — no runtime probe, no graceful-degrade path, no "works
 * on Node but not Bun" surprise.
 *
 * **Why noble specifically**: ChaCha20-Poly1305's whole reason
 * for existence is that it has a fast, simple software
 * implementation — it was designed by Bernstein for CPUs without
 * AES hardware acceleration. The performance penalty of pure-JS
 * versus native is minimal here (~tens of MB/s on a modern CPU
 * for the workloads Voltis encrypts), and noble is audited,
 * widely deployed, and the canonical TS implementation of the
 * algorithm. Native is only meaningfully faster for AES family
 * (where AES-NI shaves an order of magnitude), and AES drivers
 * stay on `node:crypto` for exactly that reason.
 *
 * **Semantic parity with the AES-GCM driver**:
 *   - Same 12-byte (96-bit) IV, sourced from the shared
 *     counter-based `IvGenerator`. Uniqueness guarantee is
 *     identical — see `IvGenerator`'s JSDoc.
 *   - Same 16-byte (128-bit) Poly1305 auth tag. Tag length is
 *     fixed at 16 by RFC 8439 — unlike GCM, ChaCha20-Poly1305
 *     does not support tag-length truncation. The driver always
 *     produces and expects 16-byte tags.
 *   - Same AAD discipline. The framework's
 *     `EnvelopeFields.buildAad(...)` produces identical bytes for
 *     both ciphers; AAD round-trip semantics match across the
 *     entire AEAD family.
 *
 * **Wire-format note**: noble's `encrypt(plaintext)` returns
 * `ciphertext || tag` concatenated as a single Uint8Array;
 * `decrypt(combined)` expects the same shape. The driver splits
 * the noble output into the envelope's separate `data` (cipher-
 * text) and `tag` fields on encrypt, and re-concatenates on
 * decrypt — this keeps the wire format symmetric with the
 * AES-GCM driver, so payload inspection tools don't have to
 * branch on algorithm.
 */
export class ChaCha20Poly1305Driver extends EncryptionDriver
{
    public static override readonly displayName: string = "ChaCha20Poly1305Driver";

    private static readonly KEY_LENGTH_BYTES: number = 32;
    private static readonly IV_LENGTH_BYTES: number = 12;
    private static readonly AUTH_TAG_LENGTH_BYTES: number = 16;

    public override readonly algorithm: EncryptionAlgorithm = EncryptionAlgorithm.ChaCha20Poly1305;
    public override readonly keyLength: number = ChaCha20Poly1305Driver.KEY_LENGTH_BYTES;
    public override readonly ivLength: number = ChaCha20Poly1305Driver.IV_LENGTH_BYTES;

    private readonly ivGenerator: IvGenerator;

    public constructor(ivGenerator: IvGenerator)
    {
        super();
        this.ivGenerator = ivGenerator;
    }

    public override async encrypt(input: EncryptInput): Promise<EncryptOutput>
    {
        const iv = this.ivGenerator.next(ChaCha20Poly1305Driver.IV_LENGTH_BYTES);

        const cipher = chacha20poly1305(input.derivedKey, iv, input.aad);
        const combined = cipher.encrypt(input.plaintext);

        // noble returns `ciphertext || tag` as one Uint8Array.
        // Split into the envelope's separate `data` and `tag`
        // fields so the wire format stays symmetric with AES-GCM.
        const tagStart = combined.length - ChaCha20Poly1305Driver.AUTH_TAG_LENGTH_BYTES;
        const ciphertext = Buffer.from(combined.subarray(0, tagStart));
        const tag = Buffer.from(combined.subarray(tagStart));

        return { iv, ciphertext, tag };
    }

    public override async decrypt(input: DecryptInput): Promise<Buffer>
    {
        if (input.tag === undefined)
        {
            // The serializer guarantees AEAD payloads carry a tag,
            // so this branch is defensive — a programmer error in
            // the manager would surface here rather than as a
            // confusing native throw from noble.
            throw new TamperedPayloadError(this.algorithm);
        }

        // RFC 8439 fixes the Poly1305 tag at exactly 16 bytes —
        // there is no truncation or extension variant. Any other
        // length is structurally malformed. Reject before passing
        // to noble: even though noble's flat-buffer API would
        // mis-attribute the boundary and fail to verify, the
        // explicit check gives a clean rejection path and matches
        // the defence-in-depth structural validation the
        // `PayloadSerializer` performs at parse time.
        //
        // No `cause` is set on the throw — that's the test-visible
        // signal that the rejection came from the length check, not
        // from noble's own auth-tag verification.
        if (input.tag.length !== ChaCha20Poly1305Driver.AUTH_TAG_LENGTH_BYTES)
        {
            throw new TamperedPayloadError(this.algorithm);
        }

        // noble's API expects `ciphertext || tag` concatenated.
        // Reverse the split done at encrypt time.
        const combined = Buffer.concat([input.ciphertext, input.tag]);

        try
        {
            const cipher = chacha20poly1305(input.derivedKey, input.iv, input.aad);
            const plaintext = cipher.decrypt(combined);
            return Buffer.from(plaintext);
        }
        catch (cause)
        {
            // noble throws on auth-tag mismatch with the message
            // "invalid tag". Wrap in TamperedPayloadError so the
            // failure mode matches the AES-GCM driver and the
            // user-facing error stays algorithm-agnostic.
            throw new TamperedPayloadError(this.algorithm, { cause });
        }
    }
}
