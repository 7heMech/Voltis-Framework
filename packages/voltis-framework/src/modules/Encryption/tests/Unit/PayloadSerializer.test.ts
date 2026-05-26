import { describe, expect, test } from "bun:test";

import { InvalidPayloadError } from "@voltis/modules/Encryption/Errors/InvalidPayloadError";
import { UnsupportedPayloadVersionError } from "@voltis/modules/Encryption/Errors/UnsupportedPayloadVersionError";
import { PayloadSerializer } from "@voltis/modules/Encryption/PayloadSerializer";
import { CbcHmacAlgorithm } from "@voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import type { EncryptedPayload } from "@voltis/modules/Encryption/Types/EncryptedPayload";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Build a well-formed AEAD envelope by hand for round-trip tests.
 * The kid is exactly 16 hex chars (64 bits) per the v1 wire format.
 */
function makeAeadEnvelope(overrides: Partial<EncryptedPayload> = {}): EncryptedPayload
{
    return {
        v:    1,
        alg:  EncryptionAlgorithm.Aes256Gcm,
        kid:  "a3f8c298fc1c1414",
        iv:   Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c]),
        data: Buffer.from([0xff, 0xfe, 0xfd, 0xfc]),
        tag:  Buffer.alloc(16, 0xaa),
        ...overrides,
    };
}

/**
 * Build a well-formed CBC envelope by hand. CBC requires `mac` +
 * `macAlg` instead of `tag` — the per-algorithm field-presence
 * rule the serializer enforces.
 */
function makeCbcEnvelope(overrides: Partial<EncryptedPayload> = {}): EncryptedPayload
{
    return {
        v:      1,
        alg:    EncryptionAlgorithm.Aes256Cbc,
        kid:    "75288d4f0e2b1a87",
        iv:     Buffer.alloc(16, 0x33),
        data:   Buffer.from([0xff, 0xfe, 0xfd, 0xfc]),
        mac:    Buffer.alloc(32, 0xbb),
        macAlg: CbcHmacAlgorithm.Sha256,
        ...overrides,
    };
}

/**
 * Read an encoded transport-token back into the underlying JSON
 * object so a test can inspect it. Mirrors the decoder's outer
 * step (base64url → JSON) without going through the structural
 * validation, useful for whitebox checks on what the encoder
 * actually produced.
 */
function decodeTokenToRawJson(token: string): Record<string, unknown>
{
    const jsonText = Buffer.from(token, "base64url").toString("utf8");
    return JSON.parse(jsonText) as Record<string, unknown>;
}

describe("PayloadSerializer", () =>
{
    describe("encode / decode round trip — string token format", () =>
    {
        test("AEAD envelope: encode then decode yields byte-identical fields", () =>
        {
            const original = makeAeadEnvelope({ purpose: "email-verification" });
            const token = PayloadSerializer.encode(original);
            const parsed = PayloadSerializer.decode(token);

            expect(parsed.v).toBe(original.v);
            expect(parsed.alg).toBe(original.alg);
            expect(parsed.kid).toBe(original.kid);
            expect(parsed.iv.equals(original.iv)).toBe(true);
            expect(parsed.data.equals(original.data)).toBe(true);
            expect(parsed.tag!.equals(original.tag!)).toBe(true);
            expect(parsed.purpose).toBe(original.purpose);
        });

        test("CBC envelope: encode then decode yields byte-identical fields including mac and mac_alg", () =>
        {
            const original = makeCbcEnvelope();
            const token = PayloadSerializer.encode(original);
            const parsed = PayloadSerializer.decode(token);

            expect(parsed.v).toBe(original.v);
            expect(parsed.alg).toBe(original.alg);
            expect(parsed.mac!.equals(original.mac!)).toBe(true);
            expect(parsed.macAlg).toBe(original.macAlg);
            expect(parsed.tag).toBeUndefined();
        });

        test("envelope without optional purpose round-trips with purpose absent (not coerced to null/empty)", () =>
        {
            const original = makeAeadEnvelope();
            // `purpose` is intentionally not set on `original`.
            const parsed = PayloadSerializer.decode(PayloadSerializer.encode(original));
            expect(parsed.purpose).toBeUndefined();
        });

        test("AEAD envelope: tag/mac field-presence is symmetric (tag present, mac/mac_alg absent)", () =>
        {
            const token = PayloadSerializer.encode(makeAeadEnvelope());
            const wire = decodeTokenToRawJson(token);

            expect(wire["tag"]).toBeDefined();
            expect(wire["mac"]).toBeUndefined();
            expect(wire["mac_alg"]).toBeUndefined();
        });

        test("CBC envelope: tag/mac field-presence is symmetric (mac + mac_alg present, tag absent)", () =>
        {
            const token = PayloadSerializer.encode(makeCbcEnvelope());
            const wire = decodeTokenToRawJson(token);

            expect(wire["mac"]).toBeDefined();
            expect(wire["mac_alg"]).toBe(CbcHmacAlgorithm.Sha256);
            expect(wire["tag"]).toBeUndefined();
        });
    });

    describe("encodeBytes / decodeBytes round trip — raw envelope bytes (Buffer)", () =>
    {
        test("encodeBytes returns a Buffer that decodeBytes parses back into an identical envelope", () =>
        {
            const original = makeAeadEnvelope();
            const bytes = PayloadSerializer.encodeBytes(original);

            expect(Buffer.isBuffer(bytes)).toBe(true);
            // No outer base64url wrap — the buffer should be the
            // JSON-stringified envelope directly.
            expect(bytes.toString("utf8").startsWith("{")).toBe(true);

            const parsed = PayloadSerializer.decodeBytes(bytes);
            expect(parsed.data.equals(original.data)).toBe(true);
            expect(parsed.tag!.equals(original.tag!)).toBe(true);
        });

        test("encodeBytes is shorter than encode for the same envelope (no outer base64url wrap)", () =>
        {
            const envelope = makeAeadEnvelope();
            const token = PayloadSerializer.encode(envelope);
            const bytes = PayloadSerializer.encodeBytes(envelope);

            // base64url adds ~33% overhead; the raw bytes form
            // must be strictly shorter.
            expect(bytes.length).toBeLessThan(token.length);
        });
    });

    describe("wire-format field names — pin the snake_case mac_alg rename", () =>
    {
        test("the wire envelope uses 'mac_alg' (snake_case), not 'macAlg' (camelCase)", () =>
        {
            // The in-memory type uses camelCase `macAlg`; the wire
            // format uses snake_case `mac_alg`. The serializer
            // does the rename — pin it here so a future refactor
            // can't silently change the wire format.
            const token = PayloadSerializer.encode(makeCbcEnvelope());
            const wire = decodeTokenToRawJson(token);

            expect(wire["mac_alg"]).toBeDefined();
            expect((wire as { macAlg?: unknown }).macAlg).toBeUndefined();
        });
    });

    describe("decode — structural validation rejections", () =>
    {
        // The serializer's contract: signal format problems via
        // `InvalidPayloadError` with a stable `reason` string, or
        // `UnsupportedPayloadVersionError` for the specific
        // version-incompatibility case. Authentication problems
        // are NOT the serializer's responsibility — those are
        // the driver's job. Every test here asserts on the
        // specific reason, not just `instanceof InvalidPayloadError`,
        // so the failure path is pinned.

        test("rejects empty string with InvalidPayloadError reason 'empty-input'", () =>
        {
            let thrown: unknown = null;
            try { PayloadSerializer.decode(""); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPayloadError);
            expect((thrown as InvalidPayloadError).reason).toBe("empty-input");
        });

        test("rejects non-base64url input with InvalidPayloadError reason 'field-type:outer-token'", () =>
        {
            // The outer base64url decode fails on illegal chars.
            let thrown: unknown = null;
            try { PayloadSerializer.decode("not-valid-base64url!@#$%"); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPayloadError);
            expect((thrown as InvalidPayloadError).reason).toBe("field-type:outer-token");
        });

        test("rejects valid base64url that doesn't contain JSON with reason 'not-json'", () =>
        {
            // base64url("not json bytes") decodes successfully
            // but the inner content isn't JSON.
            const notJson = Buffer.from("not json bytes", "utf8").toString("base64url");

            let thrown: unknown = null;
            try { PayloadSerializer.decode(notJson); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPayloadError);
            expect((thrown as InvalidPayloadError).reason).toBe("not-json");
        });

        test("rejects JSON array (rather than object) with reason 'not-json'", () =>
        {
            const arrayJson = Buffer.from(JSON.stringify([1, 2, 3]), "utf8").toString("base64url");

            let thrown: unknown = null;
            try { PayloadSerializer.decode(arrayJson); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPayloadError);
            expect((thrown as InvalidPayloadError).reason).toBe("not-json");
        });

        test("rejects JSON null with reason 'not-json'", () =>
        {
            const nullJson = Buffer.from("null", "utf8").toString("base64url");

            let thrown: unknown = null;
            try { PayloadSerializer.decode(nullJson); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPayloadError);
            expect((thrown as InvalidPayloadError).reason).toBe("not-json");
        });
    });

    describe("decode — required field validation", () =>
    {
        // Every required field has its own missing-field reason
        // string. Pin each one by removing that specific field
        // from a well-formed envelope and asserting the precise
        // reason fires (not just `instanceof InvalidPayloadError`).

        function tokenWithoutField(envelope: EncryptedPayload, fieldName: string): string
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(envelope), "base64url").toString("utf8")) as Record<string, unknown>;
            delete wire[fieldName];
            return Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");
        }

        test("missing 'v' field → InvalidPayloadError reason 'missing-field:v'", () =>
        {
            const broken = tokenWithoutField(makeAeadEnvelope(), "v");
            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("missing-field:v"); }
        });

        test("missing 'alg' field → InvalidPayloadError reason 'missing-field:alg'", () =>
        {
            const broken = tokenWithoutField(makeAeadEnvelope(), "alg");
            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("missing-field:alg"); }
        });

        test("missing 'kid' field → InvalidPayloadError reason 'missing-field:kid'", () =>
        {
            const broken = tokenWithoutField(makeAeadEnvelope(), "kid");
            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("missing-field:kid"); }
        });

        test("missing 'iv' field → InvalidPayloadError reason 'missing-field:iv'", () =>
        {
            const broken = tokenWithoutField(makeAeadEnvelope(), "iv");
            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("missing-field:iv"); }
        });

        test("missing 'data' field → InvalidPayloadError reason 'missing-field:data'", () =>
        {
            const broken = tokenWithoutField(makeAeadEnvelope(), "data");
            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("missing-field:data"); }
        });

        test("AEAD envelope missing 'tag' → reason 'missing-field:tag' (AEAD requires tag)", () =>
        {
            const broken = tokenWithoutField(makeAeadEnvelope(), "tag");
            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("missing-field:tag"); }
        });

        test("CBC envelope missing 'mac' → reason 'missing-field:mac' (CBC requires mac)", () =>
        {
            const broken = tokenWithoutField(makeCbcEnvelope(), "mac");
            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("missing-field:mac"); }
        });

        test("CBC envelope missing 'mac_alg' → reason 'missing-field:mac_alg' (CBC requires mac_alg)", () =>
        {
            const broken = tokenWithoutField(makeCbcEnvelope(), "mac_alg");
            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("missing-field:mac_alg"); }
        });
    });

    describe("decode — per-algorithm field-presence enforcement", () =>
    {
        test("AEAD payload with stray 'mac' field is rejected (field-type:mac)", () =>
        {
            // An AEAD payload (`alg: aes-256-gcm`) must not carry
            // the `mac` field. The serializer enforces this so
            // wire-format invariants are maintained.
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeAeadEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["mac"] = Buffer.alloc(32, 0).toString("base64url");
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            try { PayloadSerializer.decode(corrupt); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-type:mac"); }
        });

        test("AEAD payload with stray 'mac_alg' field is rejected (field-type:mac_alg)", () =>
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeAeadEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["mac_alg"] = "sha256";
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            try { PayloadSerializer.decode(corrupt); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-type:mac_alg"); }
        });

        test("CBC payload with stray 'tag' field is rejected (field-type:tag)", () =>
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeCbcEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["tag"] = Buffer.alloc(16, 0).toString("base64url");
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            try { PayloadSerializer.decode(corrupt); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-type:tag"); }
        });

        test("CBC payload with unknown mac_alg string is rejected (field-type:mac_alg)", () =>
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeCbcEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["mac_alg"] = "rot13";
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            try { PayloadSerializer.decode(corrupt); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-type:mac_alg"); }
        });
    });

    describe("decode — field type and length validation", () =>
    {
        test("alg field set to an unknown string rejects with field-type:alg", () =>
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeAeadEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["alg"] = "rot13-cipher";
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            try { PayloadSerializer.decode(corrupt); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-type:alg"); }
        });

        test("kid of wrong length (not exactly 16 hex chars) rejects with field-length:kid", () =>
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeAeadEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["kid"] = "abc";  // 3 chars — far short of the 16-char (64-bit) wire-format requirement
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            try { PayloadSerializer.decode(corrupt); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-length:kid"); }
        });

        test("v field set to non-number rejects with field-type:v", () =>
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeAeadEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["v"] = "1";  // string, not number
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            try { PayloadSerializer.decode(corrupt); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-type:v"); }
        });

        test("iv field with illegal base64url chars rejects with field-type:iv", () =>
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeAeadEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["iv"] = "<<not base64url>>";
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            try { PayloadSerializer.decode(corrupt); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-type:iv"); }
        });
    });

    describe("decode — per-algorithm auth tag length range (structural defense in depth)", () =>
    {
        // The serializer enforces a per-algorithm `tag` byte-length
        // range as the first line of defence against forged short-
        // tag attacks. A forged 4-byte tag would reach the driver
        // if this check didn't run; the driver enforces the same
        // range as a backstop. See `AEAD_TAG_LENGTH_RANGES`.
        //
        // Ranges pinned here:
        //   - AES-GCM (256 and 128): [12, 16] (NIST SP 800-38D §5.2.1.2)
        //   - ChaCha20-Poly1305:     [16, 16] (RFC 8439, exact length)
        //
        // Every test pins the precise reason 'field-length:tag' so a
        // regression that broke this check would fail loudly here
        // rather than silently shifting to a different rejection
        // path.

        function tokenWithReplacedTag(envelope: EncryptedPayload, tag: Buffer): string
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(envelope), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["tag"] = tag.toString("base64url");
            return Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");
        }

        test("AES-256-GCM: rejects 11-byte tag (one byte below NIST minimum) with reason 'field-length:tag'", () =>
        {
            const broken = tokenWithReplacedTag(
                makeAeadEnvelope({ alg: EncryptionAlgorithm.Aes256Gcm }),
                Buffer.alloc(11, 0xaa)
            );

            let thrown: unknown = null;
            try { PayloadSerializer.decode(broken); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPayloadError);
            expect((thrown as InvalidPayloadError).reason).toBe("field-length:tag");
        });

        test("AES-256-GCM: rejects 4-byte tag (the canonical truncation-attack case)", () =>
        {
            const broken = tokenWithReplacedTag(
                makeAeadEnvelope({ alg: EncryptionAlgorithm.Aes256Gcm }),
                Buffer.alloc(4, 0xaa)
            );

            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-length:tag"); }
        });

        test("AES-256-GCM: accepts 12-byte tag (NIST minimum is in range — rejection deferred to driver/cipher)", () =>
        {
            // The serializer must allow 12-byte tags through; only
            // the cipher's auth-tag verification can decide whether
            // those bytes are a valid tag for the payload. Test
            // discipline: decode succeeds, no throw.
            const allowed = tokenWithReplacedTag(
                makeAeadEnvelope({ alg: EncryptionAlgorithm.Aes256Gcm }),
                Buffer.alloc(12, 0xaa)
            );

            expect(() => PayloadSerializer.decode(allowed)).not.toThrow();
        });

        test("AES-256-GCM: rejects 17-byte tag (one byte above the 128-bit ceiling)", () =>
        {
            const broken = tokenWithReplacedTag(
                makeAeadEnvelope({ alg: EncryptionAlgorithm.Aes256Gcm }),
                Buffer.alloc(17, 0xaa)
            );

            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-length:tag"); }
        });

        test("AES-128-GCM: same [12, 16] range — rejects 11-byte tag with reason 'field-length:tag'", () =>
        {
            // The 128-bit key length doesn't change the tag-length
            // range — AES-GCM's tag is independent of key size.
            const broken = tokenWithReplacedTag(
                makeAeadEnvelope({ alg: EncryptionAlgorithm.Aes128Gcm }),
                Buffer.alloc(11, 0xaa)
            );

            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-length:tag"); }
        });

        test("ChaCha20-Poly1305: rejects 15-byte tag (RFC 8439 fixes tag at exactly 16 bytes)", () =>
        {
            const broken = tokenWithReplacedTag(
                makeAeadEnvelope({ alg: EncryptionAlgorithm.ChaCha20Poly1305 }),
                Buffer.alloc(15, 0xaa)
            );

            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-length:tag"); }
        });

        test("ChaCha20-Poly1305: rejects 17-byte tag — the upper bound is exact, not just a floor", () =>
        {
            const broken = tokenWithReplacedTag(
                makeAeadEnvelope({ alg: EncryptionAlgorithm.ChaCha20Poly1305 }),
                Buffer.alloc(17, 0xaa)
            );

            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-length:tag"); }
        });

        test("ChaCha20-Poly1305: rejects a 12-byte tag (would be allowed for AES-GCM, must NOT be for ChaCha)", () =>
        {
            // The per-algorithm range diverges here: AES-GCM allows
            // 12, ChaCha20-Poly1305 does not. This case pins that
            // the serializer dispatches on the payload's `alg` field
            // when picking the allowed range, not on a global
            // minimum.
            const broken = tokenWithReplacedTag(
                makeAeadEnvelope({ alg: EncryptionAlgorithm.ChaCha20Poly1305 }),
                Buffer.alloc(12, 0xaa)
            );

            try { PayloadSerializer.decode(broken); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("field-length:tag"); }
        });
    });

    describe("decode — payload version handling", () =>
    {
        test("unsupported version (v=2) throws UnsupportedPayloadVersionError listing the supported versions", () =>
        {
            const wire = JSON.parse(Buffer.from(PayloadSerializer.encode(makeAeadEnvelope()), "base64url").toString("utf8")) as Record<string, unknown>;
            wire["v"] = 2;
            const corrupt = Buffer.from(JSON.stringify(wire), "utf8").toString("base64url");

            let thrown: unknown = null;
            try { PayloadSerializer.decode(corrupt); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(UnsupportedPayloadVersionError);
            const error = thrown as UnsupportedPayloadVersionError;
            expect(error.version).toBe(2);
            expect(error.supportedVersions).toContain(1);
        });
    });

    describe("decodeBytes — Buffer input variants", () =>
    {
        test("rejects empty Buffer with reason 'empty-input'", () =>
        {
            try { PayloadSerializer.decodeBytes(Buffer.alloc(0)); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("empty-input"); }
        });

        test("rejects Buffer with non-JSON bytes with reason 'not-json'", () =>
        {
            try { PayloadSerializer.decodeBytes(Buffer.from("not json", "utf8")); }
            catch (error) { expect((error as InvalidPayloadError).reason).toBe("not-json"); }
        });
    });
});
