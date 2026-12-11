import { InvalidPayloadError } from "#voltis/modules/Encryption/Errors/InvalidPayloadError";
import { UnsupportedPayloadVersionError } from "#voltis/modules/Encryption/Errors/UnsupportedPayloadVersionError";
import { Base64Padding } from "#voltis/modules/Encryption/Internal/Base64Padding";
import { EnvelopeFields } from "#voltis/modules/Encryption/Internal/EnvelopeFields";
import { KeyFingerprint } from "#voltis/modules/Encryption/Internal/KeyFingerprint";
import { CbcHmacAlgorithm } from "#voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import type { EncryptedPayload } from "#voltis/modules/Encryption/Types/EncryptedPayload";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Encodes / decodes Lockbox envelopes between the typed
 * `EncryptedPayload` shape and the wire format.
 *
 * Wire format (v1):
 *   1. **Envelope JSON**: object with fields `v`, `alg`, `kid`, `iv`,
 *      `data`, `tag?`, `mac?`, `mac_alg?`, `purpose?`. Binary fields
 *      are base64url-encoded inside the JSON. Field-presence rules
 *      depend on the cipher family (AEAD vs CBC).
 *   2. **Transport token**: `base64url(JSON.stringify(envelope))`.
 *      This wraps the JSON into a single URL/header-safe string.
 *
 * Two encode/decode pairs are exposed:
 *   - `encode` / `decode`            — string token (transport format)
 *   - `encodeBytes` / `decodeBytes`  — raw envelope bytes, for
 *                                       callers preserving binary
 *                                       fidelity (future Storage module)
 *
 * **Authentication discipline**: `decode` / `decodeBytes` perform
 * structural validation only. They check field presence, types,
 * lengths, base64url decodability, and per-algorithm format rules —
 * but they NEVER return plaintext, only the encrypted envelope.
 * Authentication of the ciphertext itself happens later in the
 * driver. This separation is what closes the padding-oracle attack
 * class for CBC payloads.
 *
 * Stateless — every method is a pure function from inputs to output.
 * Static methods only, matching the framework's "stateless utility
 * class" convention.
 */
export class PayloadSerializer
{
    public static readonly displayName: string = "PayloadSerializer";

    private static readonly AEAD_ALGORITHMS: ReadonlySet<EncryptionAlgorithm> = new Set<EncryptionAlgorithm>([
        EncryptionAlgorithm.Aes256Gcm,
        EncryptionAlgorithm.Aes128Gcm,
        EncryptionAlgorithm.ChaCha20Poly1305,
    ]);

    /**
     * Per-AEAD-algorithm range of acceptable `tag` byte lengths.
     * Structural defence in depth — a forged envelope with a
     * truncated tag never reaches the driver, surfacing instead as
     * `InvalidPayloadError("field-length:tag")` at parse time.
     *
     * Ranges:
     *   - **AES-GCM** (256 and 128): `[12, 16]`. 12 is the
     *     NIST SP 800-38D §5.2.1.2 minimum (96-bit tag); 16 is the
     *     maximum (128-bit tag) and what the driver currently
     *     produces. The range allows future tag-length tuning in
     *     between without a wire-format break.
     *   - **ChaCha20-Poly1305**: `[16, 16]`. RFC 8439 fixes the
     *     Poly1305 tag at exactly 16 bytes — no truncation or
     *     extension variant exists.
     *
     * Each driver re-validates the same range as a backstop in case
     * a payload is constructed through manager internals without
     * going through `decode`.
     */
    private static readonly AEAD_TAG_LENGTH_RANGES: ReadonlyMap<EncryptionAlgorithm, { readonly min: number; readonly max: number }> = new Map([
        [EncryptionAlgorithm.Aes256Gcm,        { min: 12, max: 16 }],
        [EncryptionAlgorithm.Aes128Gcm,        { min: 12, max: 16 }],
        [EncryptionAlgorithm.ChaCha20Poly1305, { min: 16, max: 16 }],
    ]);

    private static readonly KNOWN_ALGORITHMS: ReadonlySet<string> = new Set<string>(Object.values(EncryptionAlgorithm));

    private static readonly KNOWN_HMAC_ALGORITHMS: ReadonlySet<string> = new Set<string>(
        Object.values(CbcHmacAlgorithm)
    );

    /**
     * Serialise an envelope to a transport-safe string token.
     */
    public static encode(envelope: EncryptedPayload): string
    {
        const wireBytes = this.encodeBytes(envelope);
        return wireBytes.toString("base64url");
    }

    /**
     * Parse a transport-safe string token to a typed envelope.
     * Throws `InvalidPayloadError` (or `UnsupportedPayloadVersionError`)
     * on any structural failure.
     */
    public static decode(token: string): EncryptedPayload
    {
        if (typeof token !== "string" || token.length === 0)
        {
            throw new InvalidPayloadError("empty-input");
        }

        const outerBytes = this.decodeBase64Url(token, "outer-token");
        return this.decodeBytes(outerBytes);
    }

    /**
     * Serialise an envelope to raw bytes (JSON-stringified UTF-8).
     * Used by `EncryptionManager.encryptBuffer` where a Buffer return
     * is preferred over the outer base64url-wrapped string.
     */
    public static encodeBytes(envelope: EncryptedPayload): Buffer
    {
        const wireObject = this.buildWireObject(envelope);
        const json = JSON.stringify(wireObject);
        return Buffer.from(json, "utf8");
    }

    /**
     * Parse raw envelope bytes (no outer base64url wrapper) to a
     * typed envelope. Used by `EncryptionManager.decryptBuffer`.
     */
    public static decodeBytes(envelope: Buffer): EncryptedPayload
    {
        if (Buffer.isBuffer(envelope) === false || envelope.length === 0)
        {
            throw new InvalidPayloadError("empty-input");
        }

        let parsed: unknown;
        try
        {
            const jsonText = envelope.toString("utf8");
            parsed = JSON.parse(jsonText);
        }
        catch (cause)
        {
            throw new InvalidPayloadError("not-json", { cause });
        }

        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) === true)
        {
            throw new InvalidPayloadError("not-json");
        }

        return this.parseWireObject(parsed as Record<string, unknown>);
    }

    private static buildWireObject(envelope: EncryptedPayload): Record<string, string | number>
    {
        const wire: Record<string, string | number> = {
            [EnvelopeFields.FIELD_VERSION]: envelope.v,
            [EnvelopeFields.FIELD_ALG]:     envelope.alg,
            [EnvelopeFields.FIELD_KID]:     envelope.kid,
            [EnvelopeFields.FIELD_IV]:      envelope.iv.toString("base64url"),
            [EnvelopeFields.FIELD_DATA]:    envelope.data.toString("base64url"),
        };

        if (envelope.tag !== undefined)
        {
            wire[EnvelopeFields.FIELD_TAG] = envelope.tag.toString("base64url");
        }

        if (envelope.mac !== undefined)
        {
            wire[EnvelopeFields.FIELD_MAC] = envelope.mac.toString("base64url");
        }

        if (envelope.macAlg !== undefined)
        {
            wire[EnvelopeFields.FIELD_MAC_ALG] = envelope.macAlg;
        }

        if (envelope.purpose !== undefined)
        {
            wire[EnvelopeFields.FIELD_PURPOSE] = envelope.purpose;
        }

        return wire;
    }

    private static parseWireObject(wire: Record<string, unknown>): EncryptedPayload
    {
        const version = this.requireNumber(wire[EnvelopeFields.FIELD_VERSION], EnvelopeFields.FIELD_VERSION);
        if (EnvelopeFields.SUPPORTED_VERSIONS.includes(version) === false)
        {
            throw new UnsupportedPayloadVersionError(version, EnvelopeFields.SUPPORTED_VERSIONS);
        }

        const algorithmString = this.requireString(wire[EnvelopeFields.FIELD_ALG], EnvelopeFields.FIELD_ALG);
        if (this.KNOWN_ALGORITHMS.has(algorithmString) === false)
        {
            throw new InvalidPayloadError(`field-type:${EnvelopeFields.FIELD_ALG}`);
        }
        const algorithm = algorithmString as EncryptionAlgorithm;

        const kid = this.requireString(wire[EnvelopeFields.FIELD_KID], EnvelopeFields.FIELD_KID);
        if (kid.length !== KeyFingerprint.FINGERPRINT_LENGTH_HEX)
        {
            throw new InvalidPayloadError(`field-length:${EnvelopeFields.FIELD_KID}`);
        }

        const iv = this.decodeBase64Url(
            this.requireString(wire[EnvelopeFields.FIELD_IV], EnvelopeFields.FIELD_IV),
            EnvelopeFields.FIELD_IV
        );

        const data = this.decodeBase64Url(
            this.requireString(wire[EnvelopeFields.FIELD_DATA], EnvelopeFields.FIELD_DATA),
            EnvelopeFields.FIELD_DATA
        );

        const purpose = this.optionalString(wire[EnvelopeFields.FIELD_PURPOSE], EnvelopeFields.FIELD_PURPOSE);

        // Per-algorithm field-presence rules. AEAD requires `tag`,
        // forbids `mac`/`mac_alg`. CBC requires `mac` + `mac_alg`,
        // forbids `tag`.
        if (this.AEAD_ALGORITHMS.has(algorithm) === true)
        {
            const tag = this.decodeBase64Url(
                this.requireString(wire[EnvelopeFields.FIELD_TAG], EnvelopeFields.FIELD_TAG),
                EnvelopeFields.FIELD_TAG
            );

            // Structural defense in depth: enforce the per-algorithm
            // auth-tag byte length range before any driver sees the
            // payload. Catches forged envelopes with truncated tags
            // (e.g. a 4-byte tag claiming to be AES-GCM, which would
            // give an attacker ~2⁻³² forgery odds if it reached the
            // cipher). Each driver also enforces the same range as
            // a backstop. See `AEAD_TAG_LENGTH_RANGES`.
            const tagRange = this.AEAD_TAG_LENGTH_RANGES.get(algorithm);
            if (tagRange === undefined)
            {
                // Defensive: every algorithm in AEAD_ALGORITHMS must
                // have a tag-length range here. Reaching this branch
                // means the two sets have drifted out of sync — a
                // programmer error, not a payload error.
                throw new InvalidPayloadError(`field-type:${EnvelopeFields.FIELD_ALG}`);
            }
            
            if (tag.length < tagRange.min || tag.length > tagRange.max)
            {
                throw new InvalidPayloadError(`field-length:${EnvelopeFields.FIELD_TAG}`);
            }

            if (wire[EnvelopeFields.FIELD_MAC] !== undefined)
            {
                throw new InvalidPayloadError(`field-type:${EnvelopeFields.FIELD_MAC}`);
            }

            if (wire[EnvelopeFields.FIELD_MAC_ALG] !== undefined)
            {
                throw new InvalidPayloadError(`field-type:${EnvelopeFields.FIELD_MAC_ALG}`);
            }

            return this.buildEnvelope({ version, algorithm, kid, iv, data, tag, purpose });
        }

        // Aes256Cbc branch. Both `mac` and `mac_alg` are required
        // and `tag` is forbidden.
        const mac = this.decodeBase64Url(
            this.requireString(wire[EnvelopeFields.FIELD_MAC], EnvelopeFields.FIELD_MAC),
            EnvelopeFields.FIELD_MAC
        );

        const macAlgString = this.requireString(wire[EnvelopeFields.FIELD_MAC_ALG], EnvelopeFields.FIELD_MAC_ALG);
        if (this.KNOWN_HMAC_ALGORITHMS.has(macAlgString) === false)
        {
            throw new InvalidPayloadError(`field-type:${EnvelopeFields.FIELD_MAC_ALG}`);
        }
        const macAlg = macAlgString as CbcHmacAlgorithm;

        if (wire[EnvelopeFields.FIELD_TAG] !== undefined)
        {
            throw new InvalidPayloadError(`field-type:${EnvelopeFields.FIELD_TAG}`);
        }

        return this.buildEnvelope({ version, algorithm, kid, iv, data, mac, macAlg, purpose });
    }

    /**
     * Final envelope assembly. Centralised so the AEAD and CBC
     * branches share one constructor — keeps optional-field
     * presence consistent and gives a single line to inspect when
     * the in-memory shape changes.
     */
    private static buildEnvelope(parts: {
        version: number;
        algorithm: EncryptionAlgorithm;
        kid: string;
        iv: Buffer;
        data: Buffer;
        tag?: Buffer;
        mac?: Buffer;
        macAlg?: CbcHmacAlgorithm;
        purpose: string | undefined;
    }): EncryptedPayload
    {
        const envelope: EncryptedPayload = {
            v:       parts.version,
            alg:     parts.algorithm,
            kid:     parts.kid,
            iv:      parts.iv,
            data:    parts.data,
            ...(parts.tag !== undefined ? { tag: parts.tag } : {}),
            ...(parts.mac !== undefined ? { mac: parts.mac } : {}),
            ...(parts.macAlg !== undefined ? { macAlg: parts.macAlg } : {}),
            ...(parts.purpose !== undefined ? { purpose: parts.purpose } : {}),
        };

        return envelope;
    }

    private static requireString(value: unknown, fieldName: string): string
    {
        if (value === undefined || value === null)
        {
            throw new InvalidPayloadError(`missing-field:${fieldName}`);
        }

        if (typeof value !== "string")
        {
            throw new InvalidPayloadError(`field-type:${fieldName}`);
        }
        
        return value;
    }

    private static optionalString(value: unknown, fieldName: string): string | undefined
    {
        if (value === undefined)
        {
            return undefined;
        }

        if (typeof value !== "string")
        {
            throw new InvalidPayloadError(`field-type:${fieldName}`);
        }

        return value;
    }

    private static requireNumber(value: unknown, fieldName: string): number
    {
        if (value === undefined || value === null)
        {
            throw new InvalidPayloadError(`missing-field:${fieldName}`);
        }

        if (typeof value !== "number" || Number.isFinite(value) === false)
        {
            throw new InvalidPayloadError(`field-type:${fieldName}`);
        }

        return value;
    }

    private static decodeBase64Url(value: string, fieldName: string): Buffer
    {
        // Buffer.from with base64url is lenient — it accepts both
        // base64 and base64url alphabets and ignores padding. We
        // round-trip to catch garbage input: if the re-encoded form
        // doesn't match the input (allowing for missing padding),
        // the input wasn't valid base64url and we reject it as
        // structural corruption rather than letting silent
        // truncation produce a wrong-length buffer downstream.
        let decoded: Buffer;
        try
        {
            decoded = Buffer.from(value, "base64url");
        }
        catch (cause)
        {
            throw new InvalidPayloadError(`field-type:${fieldName}`, { cause });
        }

        const reEncoded = decoded.toString("base64url");
        if (reEncoded !== Base64Padding.stripFrom(value))
        {
            throw new InvalidPayloadError(`field-type:${fieldName}`);
        }

        return decoded;
    }
}
