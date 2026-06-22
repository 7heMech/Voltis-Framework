import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import { InvalidPurposeError } from "@voltis/modules/Encryption/Errors/InvalidPurposeError";
import { InvalidSignatureError } from "@voltis/modules/Encryption/Errors/InvalidSignatureError";
import { InvalidSignedTokenError } from "@voltis/modules/Encryption/Errors/InvalidSignedTokenError";
import { KeyNotFoundError } from "@voltis/modules/Encryption/Errors/KeyNotFoundError";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

/**
 * Signed tokens are value-preserving: `sign(value)` produces
 * `vs1.<kid>.<base64url(value)>.<base64url(mac)>`. The value is NOT
 * confidential — anyone can split on "." and base64url-decode segment
 * index 2 to read it. The MAC (HMAC-SHA256 over the bound context plus
 * the encoded value) is the only thing that makes tampering detectable.
 *
 * These helpers exercise that wire format the way an on-the-wire
 * attacker would: pull a segment apart, mutate it, glue it back. Used
 * by the tampering cases below so each mutation is identical to what a
 * client holding the cookie could actually produce.
 */
function splitToken(token: string): [string, string, string, string]
{
    const segments = token.split(".");
    return segments as [string, string, string, string];
}

function readEncodedValueSegment(token: string): string
{
    return splitToken(token)[2];
}

/**
 * Flip one bit of the first byte of a base64url segment, re-encode,
 * and reassemble the four-segment token. Decoding the segment, XORing
 * the first byte, and re-encoding guarantees a genuinely different byte
 * sequence — unlike "edit the last base64url character", which can be a
 * no-op when the field byte-length is not a multiple of three.
 */
function flipFirstByteOfSegment(token: string, segmentIndex: 2 | 3): string
{
    const segments = splitToken(token);
    const targetSegment = segments[segmentIndex];
    const bytes = Buffer.from(targetSegment, "base64url");
    bytes[0] = bytes[0]! ^ 0x01;
    segments[segmentIndex] = bytes.toString("base64url");
    return segments.join(".");
}

describe("EncryptionManager — sign / verify / tryVerify (value-preserving authentication)", () =>
{
    let manager: EncryptionManager;

    beforeEach(() =>
    {
        manager = makeEncryptionManager();
        // The sign / verify path reaches HMAC + HKDF through the static
        // Hasher (stateless), so binding Lockbox is not strictly required
        // for manager-direct calls. We bind anyway to mirror the rest of
        // the Encryption suite and keep global state owned + reset between
        // tests.
        Lockbox.bind(manager);
    });

    afterEach(() =>
    {
        resetGlobalEncryptionManager();
    });

    describe("sign → verify round-trips the exact value", () =>
    {
        test("verify returns the same string that was signed", () =>
        {
            const token = manager.sign("locale=en-GB");
            expect(manager.verify(token)).toBe("locale=en-GB");
        });

        test("an empty string round-trips — sign(\"\") emits an empty value segment that verify() recovers as \"\"", () =>
        {
            // An empty value is legitimate (e.g. a deliberately cleared cookie
            // value). sign("") emits a structurally complete token with an empty
            // value segment (vs1.<kid>..<mac>) and verify() recovers the empty
            // string: the MAC still authenticates the empty value plus its bound
            // context, and a primitive must always verify what it just signed.
            const token = manager.sign("");
            expect(token.split(".")[2]).toBe("");
            expect(manager.verify(token)).toBe("");
        });

        test("an empty Buffer round-trips to \"\" — the Buffer form of the empty-value boundary", () =>
        {
            const token = manager.sign(Buffer.alloc(0));
            expect(manager.verify(token)).toBe("");
        });

        test("a value containing the token delimiter '.' survives the round-trip — base64url has no '.', so segments stay unambiguous", () =>
        {
            // The value is base64url-encoded into segment index 2, whose
            // alphabet never contains ".". A "." inside the cleartext value
            // therefore cannot smuggle an extra segment into the token.
            const token = manager.sign("a.b.c.d");
            expect(token.split(".")).toHaveLength(4);
            expect(manager.verify(token)).toBe("a.b.c.d");
        });

        test("a unicode value with multi-byte code points and emoji round-trips byte-for-byte", () =>
        {
            const value = "café — 🔐 — über — naïve";
            const token = manager.sign(value);
            expect(manager.verify(token)).toBe(value);
        });

        test("a value containing a literal NUL byte round-trips (the separator lives in the MAC input, not the value segment)", () =>
        {
            const value = "before\x00after";
            const token = manager.sign(value);
            expect(manager.verify(token)).toBe(value);
        });

        test("a very long value (64 KiB) round-trips intact", () =>
        {
            const value = "x".repeat(64 * 1024);
            const token = manager.sign(value);
            expect(manager.verify(token)).toBe(value);
        });

        test("a value that looks like a prototype-pollution key ('__proto__') round-trips as an ordinary string", () =>
        {
            // The value travels as opaque base64url bytes, never as an object
            // key, so special property names carry no meaning to the codec —
            // they must round-trip verbatim with no pollution or coercion.
            const token = manager.sign("__proto__");
            expect(manager.verify(token)).toBe("__proto__");
        });

        test("a value of 'constructor' round-trips as an ordinary string", () =>
        {
            const token = manager.sign("constructor");
            expect(manager.verify(token)).toBe("constructor");
        });
    });

    describe("the signed value is readable — signing provides integrity, not secrecy", () =>
    {
        test("base64url-decoding segment index 2 recovers the original value bytes", () =>
        {
            const value = "user-id=42";
            const token = manager.sign(value);

            const recovered = Buffer.from(readEncodedValueSegment(token), "base64url").toString("utf8");
            expect(recovered).toBe(value);
        });

        test("a unicode value is recoverable from segment index 2 without the key", () =>
        {
            const value = "naïve-🔓-readable";
            const token = manager.sign(value);

            const recovered = Buffer.from(readEncodedValueSegment(token), "base64url");
            expect(recovered.equals(Buffer.from(value, "utf8"))).toBe(true);
        });

        test("the token carries the vs1 scheme marker and four dot-delimited segments", () =>
        {
            const token = manager.sign("anything");
            const segments = token.split(".");

            expect(segments).toHaveLength(4);
            expect(segments[0]).toBe("vs1");
            // kid is a 16-hex-char key fingerprint.
            expect(segments[1]).toMatch(/^[0-9a-f]{16}$/);
        });
    });

    describe("Buffer value input", () =>
    {
        test("signing a Buffer and verifying yields the UTF-8 string representation of those bytes", () =>
        {
            const buffer = Buffer.from("buffer-payload", "utf8");
            const token = manager.sign(buffer);
            expect(manager.verify(token)).toBe("buffer-payload");
        });

        test("a Buffer of arbitrary (non-UTF-8) bytes is recoverable exactly from segment index 2", () =>
        {
            // verify() returns parts.value.toString("utf8"), which is lossy
            // for non-UTF-8 bytes — but the wire value segment preserves the
            // exact bytes, which is what "value is readable" guarantees.
            const binary = Buffer.from([0x00, 0xff, 0x42, 0x10, 0x80, 0xfe]);
            const token = manager.sign(binary);

            const recovered = Buffer.from(readEncodedValueSegment(token), "base64url");
            expect(recovered.equals(binary)).toBe(true);
        });
    });

    describe("HMAC determinism — signing has no IV", () =>
    {
        test("signing the same value twice yields a byte-identical token", () =>
        {
            // Unlike encrypt (which burns a fresh IV per call), sign is a
            // pure HMAC over (bound context || value) — same inputs always
            // produce the same MAC and therefore the same token. A signed
            // cookie is stable across re-signs of the same value.
            const first = manager.sign("session=abc");
            const second = manager.sign("session=abc");
            expect(first).toBe(second);
        });

        test("different values under the same key produce different tokens", () =>
        {
            const a = manager.sign("value-a");
            const b = manager.sign("value-b");
            expect(a).not.toBe(b);
        });
    });

    describe("tryVerify — Result-returning variant for normal-flow failures", () =>
    {
        test("returns Result.ok carrying the value on a happy-path verify", () =>
        {
            const token = manager.sign("ok-value");
            const result = manager.tryVerify(token);

            expect(result.ok).toBe(true);
            if (result.ok === true)
            {
                expect(result.value).toBe("ok-value");
            }
        });

        test("returns Result.error holding InvalidSignatureError (the MAC-mismatch path) when the value segment is tampered", () =>
        {
            const token = manager.sign("trusted-value");
            const tampered = flipFirstByteOfSegment(token, 2);
            const result = manager.tryVerify(tampered);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                // The tampered token still decodes cleanly (four segments,
                // valid base64url) — so the failure is the MAC comparison,
                // NOT a structural-decode rejection. Pin both the class and
                // the verification-failure message so a regression that
                // collapsed these two paths into one is caught.
                expect(result.error).toBeInstanceOf(InvalidSignatureError);
                expect(result.error).not.toBeInstanceOf(InvalidSignedTokenError);
                expect(result.error.message).toContain("failed verification");
            }
        });

        test("returns Result.error holding InvalidSignedTokenError (the structural-decode path) on a token with the wrong segment count", () =>
        {
            // "not-a-signed-token" contains no ".", so it splits into a
            // single segment and trips the segment-count guard — pin the
            // reason so this stays the segment-count branch and is not
            // silently re-routed through a different validator.
            const result = manager.tryVerify("not-a-signed-token");

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
                expect(result.error).not.toBeInstanceOf(InvalidSignatureError);
                expect((result.error as InvalidSignedTokenError).reason).toBe("expected 4 segments, got 1");
            }
        });
    });

    describe("tampering any byte of the value or MAC fails verification with InvalidSignatureError", () =>
    {
        test("flipping a byte of the value segment makes verify() throw InvalidSignatureError", () =>
        {
            const token = manager.sign("payload");
            const tampered = flipFirstByteOfSegment(token, 2);

            let thrown: unknown = null;
            try { manager.verify(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignatureError);
            // The structural decode passed (still four segments, valid
            // base64url) — the failure is the MAC comparison, NOT a
            // malformed-token rejection.
            expect(thrown).not.toBeInstanceOf(InvalidSignedTokenError);
        });

        test("flipping a byte of the MAC segment makes verify() throw InvalidSignatureError", () =>
        {
            const token = manager.sign("payload");
            const tampered = flipFirstByteOfSegment(token, 3);

            let thrown: unknown = null;
            try { manager.verify(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignatureError);
            expect(thrown).not.toBeInstanceOf(InvalidSignedTokenError);
        });

        test("the InvalidSignatureError message describes a verification failure, with no field-discriminating oracle", () =>
        {
            // The error message is identical regardless of which
            // authenticated input was altered (value, purpose, AAD, or the
            // MAC itself) — surfacing "the value changed" vs "the AAD
            // changed" would hand an attacker an oracle.
            const token = manager.sign("payload");

            let thrown: InvalidSignatureError | null = null;
            try { manager.verify(flipFirstByteOfSegment(token, 2)); }
            catch (error) { thrown = error as InvalidSignatureError; }

            expect(thrown).toBeInstanceOf(InvalidSignatureError);
            expect(thrown!.message).toContain("failed verification");
        });
    });

    describe("malformed tokens are rejected by structural decode (InvalidSignedTokenError) before any MAC work", () =>
    {
        // Pinning that these tokens fail at SignedTokenSerializer.decode —
        // InvalidSignatureError fires only AFTER a clean structural decode,
        // so an InvalidSignatureError here would mean decode wrongly let a
        // malformed token through.

        test("an empty string is rejected as a malformed token", () =>
        {
            let thrown: unknown = null;
            try { manager.verify(""); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect((thrown as InvalidSignedTokenError).reason).toBe("empty-input");
        });

        test("a token with the wrong number of segments is rejected with a segment-count reason", () =>
        {
            let thrown: unknown = null;
            try { manager.verify("vs1.deadbeefdeadbeef.onlythree"); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect((thrown as InvalidSignedTokenError).reason).toContain("segments");
        });

        test("a token with an unrecognised scheme prefix is rejected naming the bad scheme", () =>
        {
            const token = manager.sign("payload");
            const segments = splitToken(token);
            segments[0] = "vs9";
            const wrongScheme = segments.join(".");

            let thrown: unknown = null;
            try { manager.verify(wrongScheme); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect((thrown as InvalidSignedTokenError).reason).toContain("unrecognised scheme");
        });

        test("a token whose kid is the wrong length is rejected with a kid field-length reason — not a key lookup miss", () =>
        {
            // A kid of the wrong length must be caught structurally by the
            // serializer, BEFORE deriveByKid runs. If this leaked through to
            // key lookup it would surface as KeyNotFoundError instead — so
            // pinning InvalidSignedTokenError here proves the structural
            // guard fires first.
            const token = manager.sign("payload");
            const segments = splitToken(token);
            segments[1] = "tooshort";
            const badKid = segments.join(".");

            let thrown: unknown = null;
            try { manager.verify(badKid); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect(thrown).not.toBeInstanceOf(KeyNotFoundError);
            expect((thrown as InvalidSignedTokenError).reason).toBe("field-length:kid");
        });

        test("a token with MORE than four segments is rejected with a segment-count reason naming the actual count", () =>
        {
            // The complement of the too-few-segments case: a value smuggling
            // an extra "." into a raw token must not be accepted as a valid
            // four-part token. Pin the exact count so the reason is the
            // segment-count branch, not some later field guard.
            let thrown: unknown = null;
            try { manager.verify("vs1.deadbeefdeadbeef.value.mac.extra"); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect((thrown as InvalidSignedTokenError).reason).toBe("expected 4 segments, got 5");
        });

        test("a token of four empty dot-delimited segments ('...') is rejected at the scheme guard, not the empty-input guard", () =>
        {
            // "...".split(".") yields four empty strings, so the segment-count
            // guard passes and the empty scheme segment trips the
            // unrecognised-scheme branch. Pinning this proves the four-way
            // split happens before any per-field emptiness check, and that a
            // structurally-shaped-but-empty token is named by the scheme it
            // is missing.
            let thrown: unknown = null;
            try { manager.verify("..."); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect((thrown as InvalidSignedTokenError).reason).toBe("unrecognised scheme ''");
        });

        test("a token with an empty MAC segment is rejected with a missing-field:mac reason — distinct from a tampered MAC", () =>
        {
            // An empty MAC segment is a structural defect caught at decode,
            // before any timing-safe compare. It must surface as
            // missing-field:mac (InvalidSignedTokenError), NOT as the
            // InvalidSignatureError a present-but-wrong MAC would produce.
            const token = manager.sign("payload");
            const segments = splitToken(token);
            segments[3] = "";
            const emptyMacToken = segments.join(".");

            let thrown: unknown = null;
            try { manager.verify(emptyMacToken); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect(thrown).not.toBeInstanceOf(InvalidSignatureError);
            expect((thrown as InvalidSignedTokenError).reason).toBe("missing-field:mac");
        });

        test("a value segment that is not valid base64url is rejected with a field-encoding:value reason", () =>
        {
            // The serializer round-trips each base64url segment to reject
            // genuine garbage that decodes leniently. A non-base64url value
            // segment must fail at decode (field-encoding:value), never reach
            // the MAC comparison, and never be mistaken for a tampered-but-
            // well-formed value.
            const token = manager.sign("payload");
            const segments = splitToken(token);
            segments[2] = "!!!not-base64url!!!";
            const badValueToken = segments.join(".");

            let thrown: unknown = null;
            try { manager.verify(badValueToken); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect(thrown).not.toBeInstanceOf(InvalidSignatureError);
            expect((thrown as InvalidSignedTokenError).reason).toBe("field-encoding:value");
        });

        test("a MAC segment that is not valid base64url is rejected with a field-encoding:mac reason — before the timing-safe compare", () =>
        {
            // The MAC segment is validated as base64url at decode too, so a
            // garbage MAC fails structurally (field-encoding:mac) rather than
            // at the downstream compare. This keeps the two MAC-failure modes
            // distinct: malformed MAC → InvalidSignedTokenError, well-formed
            // but wrong MAC → InvalidSignatureError.
            const token = manager.sign("payload");
            const segments = splitToken(token);
            segments[3] = "!!!not-base64url!!!";
            const badMacToken = segments.join(".");

            let thrown: unknown = null;
            try { manager.verify(badMacToken); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect(thrown).not.toBeInstanceOf(InvalidSignatureError);
            expect((thrown as InvalidSignedTokenError).reason).toBe("field-encoding:mac");
        });

        test("a whitespace-only token is rejected as the wrong segment count, not as empty-input", () =>
        {
            // "   " is a non-empty string, so it clears the empty-input type
            // guard but splits into a single segment — the segment-count
            // branch fires. Pin the reason so this stays distinct from the
            // genuinely-empty "" case below.
            let thrown: unknown = null;
            try { manager.verify("   "); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidSignedTokenError);
            expect((thrown as InvalidSignedTokenError).reason).toBe("expected 4 segments, got 1");
        });
    });

    describe("unknown kid — token signed under a key this application no longer holds", () =>
    {
        test("verify() throws KeyNotFoundError carrying the unknown kid when neither current nor previous keys match", () =>
        {
            // Sign under key A, then verify under a manager whose current +
            // previous key set does not include A. The token's kid is
            // structurally valid (16 hex chars) but resolves to no key, so
            // deriveByKid throws KeyNotFoundError.
            const signerKey = "base64:" + Buffer.alloc(32, 0xa1).toString("base64");
            const verifierKey = "base64:" + Buffer.alloc(32, 0xb2).toString("base64");

            const signer = makeEncryptionManager({ appKey: signerKey });
            const verifier = makeEncryptionManager({ appKey: verifierKey });

            const token = signer.sign("cross-app-value");
            const signerKid = splitToken(token)[1];

            let thrown: unknown = null;
            try { verifier.verify(token); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(KeyNotFoundError);
            expect((thrown as KeyNotFoundError).kid).toBe(signerKid);
        });

        test("tryVerify() collapses the unknown-kid failure into Result.error holding KeyNotFoundError", () =>
        {
            const signerKey = "base64:" + Buffer.alloc(32, 0xa1).toString("base64");
            const verifierKey = "base64:" + Buffer.alloc(32, 0xb2).toString("base64");

            const signer = makeEncryptionManager({ appKey: signerKey });
            const verifier = makeEncryptionManager({ appKey: verifierKey });

            const token = signer.sign("cross-app-value");
            const result = verifier.tryVerify(token);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(KeyNotFoundError);
            }
        });
    });

    describe("key rotation — a token signed under a previous key still verifies", () =>
    {
        test("verify succeeds when the signing key is the current manager's previous key (rotation chain lookup by kid)", () =>
        {
            // keyA is rotated out (now in APP_PREVIOUS_KEYS), keyB is current.
            // A token signed under keyA must still verify, because verify
            // looks the signing key up by the token's kid across the whole
            // rotation chain.
            const keyA = "base64:" + Buffer.alloc(32, 0x11).toString("base64");
            const keyB = "base64:" + Buffer.alloc(32, 0x22).toString("base64");

            const oldSigner = makeEncryptionManager({ appKey: keyA });
            const rotatedVerifier = makeEncryptionManager({ appKey: keyB, previousKeys: [keyA] });

            const token = oldSigner.sign("signed-before-rotation");
            expect(rotatedVerifier.verify(token)).toBe("signed-before-rotation");
        });

        test("a token signed under the new current key also verifies after rotation", () =>
        {
            const keyA = "base64:" + Buffer.alloc(32, 0x11).toString("base64");
            const keyB = "base64:" + Buffer.alloc(32, 0x22).toString("base64");

            const rotated = makeEncryptionManager({ appKey: keyB, previousKeys: [keyA] });

            const token = rotated.sign("signed-after-rotation");
            expect(rotated.verify(token)).toBe("signed-after-rotation");
        });
    });

    describe("driver binding has no effect on signing — sign is pure HMAC, the cipher is never consulted", () =>
    {
        test("forDriver(...).sign produces the same token as the default sign — the bound algorithm is ignored by the HMAC path", () =>
        {
            // sign / verify reach HMAC + HKDF directly and never touch an
            // EncryptionDriver, so binding a non-default cipher must not
            // change the produced token. If forDriver ever leaked into the
            // signature input, these two tokens would diverge.
            const boundToken = manager.forDriver(EncryptionAlgorithm.Aes256Cbc).sign("driver-irrelevant");
            const defaultToken = manager.sign("driver-irrelevant");

            expect(boundToken).toBe(defaultToken);
        });

        test("forDriver(...).verify accepts a token signed under the default path, and vice versa", () =>
        {
            const boundToken = manager.forDriver(EncryptionAlgorithm.ChaCha20Poly1305).sign("cross-binding");

            expect(manager.verify(boundToken)).toBe("cross-binding");
            expect(manager.forDriver(EncryptionAlgorithm.Aes256Gcm).verify(manager.sign("cross-binding"))).toBe("cross-binding");
        });
    });

    describe("purpose binding — a purpose-scoped signature is only valid under the same purpose", () =>
    {
        test("forPurpose('p').sign(v) verifies under forPurpose('p')", () =>
        {
            const token = manager.forPurpose("cookie").sign("locale=en-GB");
            expect(manager.forPurpose("cookie").verify(token)).toBe("locale=en-GB");
        });

        test("a purpose-scoped token does NOT verify under the default (no-purpose) path — derived keys are independent", () =>
        {
            // forPurpose("cookie") derives its signing key under the HKDF
            // info "voltis.encryption:purpose:cookie"; the default path
            // derives under "voltis.encryption:default". Different keys →
            // the recomputed MAC differs → InvalidSignatureError. This is
            // the MAC-mismatch path, not a structural decode failure.
            const token = manager.forPurpose("cookie").sign("locale=en-GB");
            const result = manager.tryVerify(token);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignatureError);
            }
        });

        test("a purpose-scoped token does NOT verify under a different purpose — the MAC-mismatch path, not a decode failure", () =>
        {
            const token = manager.forPurpose("cookie").sign("locale=en-GB");
            const result = manager.forPurpose("other").tryVerify(token);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignatureError);
                expect(result.error).not.toBeInstanceOf(InvalidSignedTokenError);
                expect(result.error.message).toContain("failed verification");
            }
        });

        test("the default-purpose token does NOT verify under a forPurpose binding — the asymmetry holds both ways", () =>
        {
            const token = manager.sign("locale=en-GB");
            const result = manager.forPurpose("cookie").tryVerify(token);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignatureError);
            }
        });

        test("the empty-string purpose is a distinct binding from the default (null) purpose — they do not cross-verify", () =>
        {
            // KeyManager derives forPurpose("") under the
            // "voltis.encryption:purpose:" HKDF info, while the default path
            // uses "voltis.encryption:default" — cryptographically independent
            // keys. forPurpose("") must self-verify yet fail under the
            // default path, proving "" is not silently collapsed into null.
            const token = manager.forPurpose("").sign("empty-purpose-value");

            expect(manager.forPurpose("").verify(token)).toBe("empty-purpose-value");

            const crossResult = manager.tryVerify(token);
            expect(crossResult.ok).toBe(false);
            if (crossResult.ok === false)
            {
                expect(crossResult.error).toBeInstanceOf(InvalidSignatureError);
            }
        });

        test("forPurpose with a purpose containing a NUL byte throws InvalidPurposeError at the binding call, before any signing", () =>
        {
            // The AAD format reserves \x00 as its segment separator, so a
            // purpose containing one would defeat the boundary-shift defence.
            // createBoundLockbox guards this at forPurpose(...) time — the
            // failure must be InvalidPurposeError('contains-null-byte'), not a
            // later signing or verification error.
            let thrown: unknown = null;
            try { manager.forPurpose("cookie\x00admin").sign("x"); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidPurposeError);
            expect(thrown).not.toBeInstanceOf(InvalidSignatureError);
            expect((thrown as InvalidPurposeError).reason).toBe("contains-null-byte");
        });
    });

    describe("AAD binding — signing AAD must match on verify", () =>
    {
        test("sign(v, { aad }) verifies with the same aad", () =>
        {
            const token = manager.sign("payload", { aad: "cookie-name=session" });
            expect(manager.verify(token, { aad: "cookie-name=session" })).toBe("payload");
        });

        test("verifying with a different aad fails on the MAC-mismatch path with InvalidSignatureError", () =>
        {
            const token = manager.sign("payload", { aad: "cookie-name=session" });
            const result = manager.tryVerify(token, { aad: "cookie-name=other" });

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                // The token is structurally intact — the bound AAD differs,
                // so the recomputed MAC differs. Pin the verification-failure
                // message so this stays the MAC-mismatch path and is never a
                // structural-decode rejection in disguise.
                expect(result.error).toBeInstanceOf(InvalidSignatureError);
                expect(result.error).not.toBeInstanceOf(InvalidSignedTokenError);
                expect(result.error.message).toContain("failed verification");
            }
        });

        test("verifying with no aad, when the token was signed with one, fails with InvalidSignatureError", () =>
        {
            const token = manager.sign("payload", { aad: "cookie-name=session" });
            const result = manager.tryVerify(token);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignatureError);
            }
        });

        test("verifying with an aad, when the token was signed without one, fails with InvalidSignatureError", () =>
        {
            const token = manager.sign("payload");
            const result = manager.tryVerify(token, { aad: "cookie-name=session" });

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignatureError);
            }
        });

        test("a Buffer aad and the equivalent string aad bind to the same MAC", () =>
        {
            // EnvelopeFields.normaliseUserAad converts a string aad to its
            // UTF-8 bytes, so a string aad and a Buffer of the same bytes
            // are interchangeable across sign / verify.
            const token = manager.sign("payload", { aad: Buffer.from("ctx", "utf8") });
            expect(manager.verify(token, { aad: "ctx" })).toBe("payload");
        });
    });

    describe("error-class contract — every sign/verify failure is part of the EncryptionError family", () =>
    {
        test("InvalidSignatureError is an EncryptionError with the stable code, name, and displayName", () =>
        {
            const token = manager.sign("payload");

            let thrown: InvalidSignatureError | null = null;
            try { manager.verify(flipFirstByteOfSegment(token, 3)); }
            catch (error) { thrown = error as InvalidSignatureError; }

            expect(thrown).toBeInstanceOf(EncryptionError);
            expect(thrown!.code).toBe("encryption-invalid-signature");
            expect(thrown!.name).toBe("InvalidSignatureError");
            expect(InvalidSignatureError.displayName).toBe("InvalidSignatureError");
        });

        test("InvalidSignedTokenError is an EncryptionError with the stable code, name, and displayName", () =>
        {
            let thrown: InvalidSignedTokenError | null = null;
            try { manager.verify("garbage-token"); }
            catch (error) { thrown = error as InvalidSignedTokenError; }

            expect(thrown).toBeInstanceOf(EncryptionError);
            expect(thrown!.code).toBe("encryption-invalid-signed-token");
            expect(thrown!.name).toBe("InvalidSignedTokenError");
            expect(InvalidSignedTokenError.displayName).toBe("InvalidSignedTokenError");
        });

        test("KeyNotFoundError is an EncryptionError with the stable code, name, and displayName", () =>
        {
            const signerKey = "base64:" + Buffer.alloc(32, 0xa1).toString("base64");
            const verifierKey = "base64:" + Buffer.alloc(32, 0xb2).toString("base64");
            const signer = makeEncryptionManager({ appKey: signerKey });
            const verifier = makeEncryptionManager({ appKey: verifierKey });

            const token = signer.sign("value");

            let thrown: KeyNotFoundError | null = null;
            try { verifier.verify(token); }
            catch (error) { thrown = error as KeyNotFoundError; }

            expect(thrown).toBeInstanceOf(EncryptionError);
            expect(thrown!.code).toBe("encryption-key-not-found");
            expect(thrown!.name).toBe("KeyNotFoundError");
            expect(KeyNotFoundError.displayName).toBe("KeyNotFoundError");
        });

        test("InvalidSignedTokenError passes a provided { cause } through to the standard Error cause slot", () =>
        {
            const cause = new Error("underlying decode failure");
            const error = new InvalidSignedTokenError("field-encoding:value", { cause });

            expect(error.cause).toBe(cause);
            expect(error.reason).toBe("field-encoding:value");
        });

        test("InvalidSignatureError passes a provided { cause } through to the standard Error cause slot", () =>
        {
            const cause = new Error("underlying mac failure");
            const error = new InvalidSignatureError({ cause });

            expect(error.cause).toBe(cause);
        });

        test("KeyNotFoundError passes a provided { cause } through to the standard Error cause slot", () =>
        {
            const cause = new Error("underlying lookup failure");
            const error = new KeyNotFoundError("0123456789abcdef", { cause });

            expect(error.cause).toBe(cause);
            expect(error.kid).toBe("0123456789abcdef");
        });
    });

    describe("tryVerify edge inputs — the structural decode guard catches non-string and empty tokens", () =>
    {
        test("a non-string token is caught by the serializer's type guard and collapsed into Result.error holding InvalidSignedTokenError", () =>
        {
            // SignedTokenSerializer.decode's first guard rejects any
            // non-string (including undefined) as "empty-input", which is an
            // EncryptionError — so tryVerify wraps it into Result.error
            // rather than throwing. Pinning the reason proves the type guard
            // fired, not some later parsing branch.
            const result = manager.tryVerify(undefined as unknown as string);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
                expect((result.error as InvalidSignedTokenError).reason).toBe("empty-input");
            }
        });

        test("a numeric token is caught by the type guard as empty-input, not coerced to a string and parsed", () =>
        {
            // The serializer's `typeof token !== "string"` guard rejects a
            // number before any `.split(".")` — so a number must surface as
            // empty-input, never as a segment-count or scheme failure that
            // would imply it was stringified and parsed.
            const result = manager.tryVerify(123 as unknown as string);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
                expect((result.error as InvalidSignedTokenError).reason).toBe("empty-input");
            }
        });

        test("an object token is caught by the type guard as empty-input", () =>
        {
            const result = manager.tryVerify({} as unknown as string);

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidSignedTokenError);
                expect((result.error as InvalidSignedTokenError).reason).toBe("empty-input");
            }
        });
    });
});
