import { InvalidSignedTokenError } from "@voltis/modules/Encryption/Errors/InvalidSignedTokenError";
import { Base64Padding } from "@voltis/modules/Encryption/Internal/Base64Padding";
import { KeyFingerprint } from "@voltis/modules/Encryption/Internal/KeyFingerprint";

/**
 * Encodes / decodes Lockbox **signed tokens** between their parts and
 * the wire format. A signed token carries a *readable* value (the value
 * is recoverable by any reader, including client-side JS) plus a MAC
 * that makes tampering detectable — the integrity-only partner of the
 * encrypted envelope format owned by `PayloadSerializer`.
 *
 * Wire format (v1):
 *
 *     vs1.<kid>.<base64url(value)>.<base64url(mac)>
 *
 *   - `vs1`              — scheme + version marker ("voltis signed v1").
 *                          A signed token is dot-delimited; an encrypted
 *                          envelope is a single base64url blob with no
 *                          dots, so the two formats never collide.
 *   - `kid`              — 16-hex-char key fingerprint, identifying which
 *                          APP_KEY signed the token so verification works
 *                          across key rotation (via `KeyManager.deriveByKid`).
 *   - `base64url(value)` — the signed value. Recoverable by any reader:
 *                          split on ".", take segment index 2, base64url-
 *                          decode. THIS IS NOT CONFIDENTIAL — signing
 *                          provides integrity, not secrecy. Use `encrypt`
 *                          when the value must stay hidden.
 *   - `base64url(mac)`   — HMAC-SHA256 over the bound context (version +
 *                          purpose + AAD) and the encoded value, keyed by
 *                          the per-purpose derived key.
 *
 * Every segment after the scheme is dot-free (hex `kid`, base64url value
 * and MAC), so a 4-way split is unambiguous. base64url here is the
 * canonical no-padding form Bun emits via `Buffer.toString("base64url")`.
 *
 * Stateless — every method is a pure function from inputs to output.
 * `decode` performs structural validation only; it never authenticates.
 * Authentication is the manager's job (recompute + timing-safe compare),
 * mirroring `PayloadSerializer`'s decode-validates-only discipline.
 */
export class SignedTokenSerializer
{
    public static readonly displayName: string = "SignedTokenSerializer";

    /**
     * Scheme + version marker. A signed token always starts with this
     * segment; bumping it is a wire-format change handled the same way
     * as `EnvelopeFields.PAYLOAD_VERSION`.
     */
    public static readonly SCHEME: string = "vs1";

    private static readonly SEGMENT_COUNT: number = 4;

    public static encode(parts: { kid: string; encodedValue: string; mac: string }): string
    {
        return `${this.SCHEME}.${parts.kid}.${parts.encodedValue}.${parts.mac}`;
    }

    public static decode(token: string): { kid: string; encodedValue: string; value: Buffer; mac: string }
    {
        if (typeof token !== "string" || token.length === 0)
        {
            throw new InvalidSignedTokenError("empty-input");
        }

        const segments = token.split(".");
        if (segments.length !== this.SEGMENT_COUNT)
        {
            throw new InvalidSignedTokenError(`expected ${this.SEGMENT_COUNT} segments, got ${segments.length}`);
        }

        const [scheme, kid, encodedValue, mac] = segments as [string, string, string, string];

        if (scheme !== this.SCHEME)
        {
            throw new InvalidSignedTokenError(`unrecognised scheme '${scheme}'`);
        }

        if (kid.length !== KeyFingerprint.FINGERPRINT_LENGTH_HEX)
        {
            throw new InvalidSignedTokenError("field-length:kid");
        }

        if (mac.length === 0)
        {
            throw new InvalidSignedTokenError("missing-field:mac");
        }

        // An empty value segment is legitimate: signing an empty value (e.g. a
        // deliberately cleared cookie) is valid, and the MAC still authenticates
        // the empty value plus its bound context — exactly as encrypt/decrypt
        // round-trips an empty plaintext. So only the MAC must be non-empty; an
        // empty value segment decodes to an empty Buffer below.
        const value = this.decodeBase64Url(encodedValue, "value");

        // Validate the MAC segment is well-formed base64url too, so a
        // garbage token fails structurally here rather than at the
        // timing-safe compare downstream.
        this.decodeBase64Url(mac, "mac");

        return { kid, encodedValue, value, mac };
    }

    private static decodeBase64Url(value: string, fieldName: string): Buffer
    {
        let decoded: Buffer;
        try
        {
            decoded = Buffer.from(value, "base64url");
        }
        catch (cause)
        {
            throw new InvalidSignedTokenError(`field-encoding:${fieldName}`, { cause });
        }

        // Buffer.from(base64url) is lenient — round-trip to reject genuine
        // garbage that happens to decode to something. Strip any trailing
        // padding on the input before comparing, since the canonical
        // re-encode is unpadded.
        if (decoded.toString("base64url") !== Base64Padding.stripFrom(value))
        {
            throw new InvalidSignedTokenError(`field-encoding:${fieldName}`);
        }

        return decoded;
    }
}
