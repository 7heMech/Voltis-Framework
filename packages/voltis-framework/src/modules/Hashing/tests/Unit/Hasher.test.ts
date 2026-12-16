import { createHmac } from "node:crypto";

import { afterEach, describe, expect, test } from "bun:test";

import { InvalidEncodingError } from "#voltis/modules/Hashing/Errors/InvalidEncodingError";
import { UnsupportedAlgorithmError } from "#voltis/modules/Hashing/Errors/UnsupportedAlgorithmError";
import { Hasher } from "#voltis/modules/Hashing/Hasher";
import { DigestAlgorithm } from "#voltis/modules/Hashing/Types/DigestAlgorithm";
import { DigestEncoding } from "#voltis/modules/Hashing/Types/DigestEncoding";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

// Canonical reference vectors — `sha256("hello")` is a well-known
// fixed value, so we can assert against the byte-exact output.
const SHA256_HELLO_HEX = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
const BLAKE3_HELLO_HEX = "ea8f163db38682925e4491c5e58d4bb3506ef8c14eb78a86e908c5624a67200f";

describe("Hasher (static facade)", () => {
    describe("digest — generic dispatch", () => {
        test("defaults to SHA-256 with hex encoding", () => {
            // Calling with no options is the most common shape; pin
            // the defaults so a future change is deliberate.
            expect(Hasher.digest("hello")).toBe(SHA256_HELLO_HEX);
        });

        test("accepts every member of DigestAlgorithm without throwing", () => {
            // Smoke test against the algorithm union — drift between
            // SupportedAlgorithms and the actual dispatch would be
            // caught here. We don't assert byte values for every
            // algorithm (other tests pin canonical vectors), just
            // that the call resolves to a string.
            for (const algorithm of Object.values(DigestAlgorithm))
            {
                const result = Hasher.digest("hello", { algorithm });
                expect(typeof result).toBe("string");
                expect(result.length).toBeGreaterThan(0);
            }
        });

        test("throws UnsupportedAlgorithmError for an algorithm name not in the union", () => {
            // The runtime guard catches strings escaping the union —
            // typically from untyped config or JSON inputs.
            expect(() => Hasher.digest("x", { algorithm: "rot13" as DigestAlgorithm })).toThrow(UnsupportedAlgorithmError);
        });

        test("throws InvalidEncodingError for an unsupported encoding", () => {
            // The encoding validator runs before the digest itself —
            // matching the same boundary-check pattern as the algorithm
            // guard.
            expect(() => Hasher.digest("x", { encoding: "binary" as DigestEncoding })).toThrow(InvalidEncodingError);
        });
    });

    describe("shorthand digesters", () => {
        test("sha256 produces the canonical hex digest of 'hello'", () => {
            expect(Hasher.sha256("hello")).toBe(SHA256_HELLO_HEX);
        });

        test("sha256 with base64 encoding returns the same bytes in base64", () => {
            // Encoding-equivalence: same digest bytes, different
            // textual encoding. Decode-and-compare confirms it.
            const hex = Hasher.sha256("hello", { encoding: DigestEncoding.Hex });
            const base64 = Hasher.sha256("hello", { encoding: DigestEncoding.Base64 });
            expect(Buffer.from(base64, "base64").toString("hex")).toBe(hex);
        });

        test("sha512 produces a 128-hex-char digest", () => {
            // SHA-512 outputs 64 bytes → 128 hex chars. Pin the
            // length so a wiring mistake (e.g. accidentally
            // routing to sha256) is caught.
            const result = Hasher.sha512("hello");
            expect(result).toHaveLength(128);
        });

        test("blake2b defaults to the 256-bit variant — 64 hex chars output", () => {
            const result = Hasher.blake2b("hello");
            expect(result).toHaveLength(64);
        });

        test("blake2b with { bits: 512 } produces the 512-bit variant — 128 hex chars output", () => {
            const result = Hasher.blake2b("hello", { bits: 512 });
            expect(result).toHaveLength(128);
        });

        test("blake3 produces the canonical hex digest of 'hello' (verifies the @noble/hashes path)", () => {
            // Pin the exact byte-equivalent so a change in the
            // @noble/hashes wiring would be caught — including the
            // v2 import path transition.
            expect(Hasher.blake3("hello")).toBe(BLAKE3_HELLO_HEX);
        });

        test("md5 and sha1 still produce digests for legacy uses", () => {
            // We don't recommend them but we do support them.
            // Pinning lengths catches accidental disabling.
            expect(Hasher.md5("hello")).toHaveLength(32);
            expect(Hasher.sha1("hello")).toHaveLength(40);
        });

        test("input as Buffer produces the same digest as the equivalent string", () => {
            // Buffer + string are both accepted inputs; for UTF-8
            // strings the byte sequence is identical so the digests
            // must match. Catches regressions where one branch goes
            // through a different encoding.
            const stringDigest = Hasher.sha256("hello");
            const bufferDigest = Hasher.sha256(Buffer.from("hello", "utf8"));
            expect(bufferDigest).toBe(stringDigest);
        });

        test("multibyte UTF-8 input produces a digest that depends on the byte sequence — emoji aren't truncated", () => {
            // 🙂 is a 4-byte UTF-8 sequence. A naive Latin-1 path
            // would corrupt this and produce a different digest.
            const digest = Hasher.sha256("🙂");
            // Known value derived from the actual SHA-256 of the
            // 4-byte UTF-8 encoding of U+1F642.
            expect(digest).toHaveLength(64);
            // Compare against an independently-computed reference:
            // node:crypto going through createHash should agree.
            const reference = Bun.CryptoHasher.hash("sha256", "🙂", "hex");
            expect(digest).toBe(reference);
        });
    });

    describe("hmac + verifyHmac", () => {
        test("hmac produces the same value as node:crypto.createHmac for the same inputs", () => {
            // The wrapper is thin but the inputs route through
            // CryptoUtilities.normaliseKey — confirm the output
            // matches the canonical primitive byte-for-byte.
            const computed = Hasher.hmac("payload", "secret-key", { algorithm: DigestAlgorithm.Sha256 });
            const reference = createHmac("sha256", Buffer.from("secret-key", "utf8"))
                .update("payload")
                .digest("hex");
            expect(computed).toBe(reference);
        });

        test("hmac defaults to SHA-512 + hex encoding (operational choice — faster on 64-bit, audit-friendly)", () => {
            // Pin the default algorithm + encoding pair. A silent
            // change of either side would slip past tests that only
            // round-trip through `hmac` + `verifyHmac`. See the
            // `Hasher.hmac` JSDoc for the operational reasoning (it
            // is NOT a security upgrade over SHA-256 — both are well
            // beyond breakable as HMAC primitives).
            const explicit = Hasher.hmac("payload", "secret", { algorithm: DigestAlgorithm.Sha512, encoding: DigestEncoding.Hex });
            const defaulted = Hasher.hmac("payload", "secret");
            expect(defaulted).toBe(explicit);
            // SHA-512 hex output is exactly 128 chars (64 bytes × 2).
            // Pinning the length too means a silent regression back
            // to SHA-256 (64-char output) would fail this test loudly
            // — even if the algorithm token somehow stayed correct.
            expect(defaulted.length).toBe(128);
        });

        test("verifyHmac returns true for a matching expected value", () => {
            const computed = Hasher.hmac("payload", "secret");
            expect(Hasher.verifyHmac("payload", "secret", computed)).toBe(true);
        });

        test("verifyHmac returns false for a tampered payload (single-character change)", () => {
            const computed = Hasher.hmac("payload", "secret");
            // Flip one character of the payload — confirms the MAC
            // really does cover the message.
            expect(Hasher.verifyHmac("payloaq", "secret", computed)).toBe(false);
        });

        test("verifyHmac returns false for a tampered MAC (single-character change)", () => {
            const computed = Hasher.hmac("payload", "secret");
            // Mutate the last hex character — produces a still-valid
            // hex string of the same length, so length-mismatch isn't
            // what catches it (the underlying timingSafeEqual is).
            const tampered = computed.slice(0, -1) + (computed.endsWith("0") ? "1" : "0");
            expect(Hasher.verifyHmac("payload", "secret", tampered)).toBe(false);
        });

        test("verifyHmac is length-safe — returns false instead of throwing for a wrong-length expected", () => {
            // The length-safety property is the reason we wrap
            // crypto.timingSafeEqual at all. A truncated expected
            // value must collapse to `false` not blow up.
            const computed = Hasher.hmac("payload", "secret");
            expect(Hasher.verifyHmac("payload", "secret", computed.slice(0, 10))).toBe(false);
        });

        test("verifyHmac accepts an uppercase-hex `expected` against the lowercase-hex MAC (RFC 4648 §8 — hex is case-insensitive)", () => {
            // Real-world footgun before this normalisation landed: a
            // webhook provider that emits uppercase signatures, a
            // database column that uppercases on read, or a manually-
            // typed test fixture would silently fail verification
            // against the lowercase digest `node:crypto` emits — with
            // no error message and no hint about why. Hex is case-
            // insensitive by spec, so lower-casing the caller-supplied
            // `expected` before the byte-exact compare is the
            // documented and safe fix.
            const computed = Hasher.hmac("payload", "secret");
            expect(Hasher.verifyHmac("payload", "secret", computed.toUpperCase())).toBe(true);
        });

        test("verifyHmac accepts a mixed-case-hex `expected` — partial uppercasing must also normalise", () => {
            // Defensive case: half-uppercased values (e.g. from
            // `String.prototype.replace` in a downstream system, or
            // a flaky data-pipeline transformer that touched some
            // chars but not others) must verify too. The normalisation
            // is a single .toLowerCase() pass, so any mix lands at the
            // canonical lowercase form.
            const computed = Hasher.hmac("payload", "secret");
            const mixed = computed
                .split("")
                .map((character, index) => index % 2 === 0 ? character.toUpperCase() : character)
                .join("");
            expect(Hasher.verifyHmac("payload", "secret", mixed)).toBe(true);
        });

        test("verifyHmac STILL returns false for a wrong MAC, even after case-folding — normalisation must not turn the check into a tautology", () => {
            // Safety pin: confirms the case-folding only fixes the
            // case-mismatch class of failure; it does not silently
            // accept any input that happens to share the canonical
            // form's character set. A genuinely wrong MAC (entirely
            // different bytes) still fails the timing-safe compare.
            const computed = Hasher.hmac("payload", "secret");
            const wrongMac = "f".repeat(computed.length).toUpperCase();
            expect(wrongMac.length).toBe(computed.length); // sanity: same shape, different bytes
            expect(Hasher.verifyHmac("payload", "secret", wrongMac)).toBe(false);
        });

        test("verifyHmac with base64 encoding is byte-exact — does NOT normalise case (RFC 4648 §4 — base64 alphabet is case-sensitive)", () => {
            // The case-fold applies ONLY to hex. base64's alphabet
            // distinguishes uppercase and lowercase as different
            // characters ('A' is value 0; 'a' is value 26), so a
            // case-folded base64 string is a different binary value.
            // Lower-casing here would silently accept invalid encodings
            // — exactly the opposite of the safety improvement the hex
            // path delivers.
            const computed = Hasher.hmac("payload", "secret", { encoding: DigestEncoding.Base64 });
            expect(Hasher.verifyHmac("payload", "secret", computed, { encoding: DigestEncoding.Base64 })).toBe(true);
            // Toggling case on a real base64 MAC produces a different
            // binary value — must fail. (A MAC with no alpha chars
            // would be a degenerate case; sha256 base64 output always
            // contains letters, so this is realistic.)
            expect(Hasher.verifyHmac("payload", "secret", computed.toUpperCase(), { encoding: DigestEncoding.Base64 })).toBe(false);
        });

        test("verifyHmac with base64url encoding is byte-exact — does NOT normalise case either", () => {
            // Same property as base64: the base64url alphabet
            // (RFC 4648 §5, URL-safe variant) is case-sensitive.
            // Lower-casing would corrupt the value.
            const computed = Hasher.hmac("payload", "secret", { encoding: DigestEncoding.Base64Url });
            expect(Hasher.verifyHmac("payload", "secret", computed, { encoding: DigestEncoding.Base64Url })).toBe(true);
            expect(Hasher.verifyHmac("payload", "secret", computed.toUpperCase(), { encoding: DigestEncoding.Base64Url })).toBe(false);
        });

        test("hmac throws UnsupportedAlgorithmError when given BLAKE2 or BLAKE3 — they aren't HMAC-compatible", () => {
            // The hmac surface only accepts the SHA family + MD5 +
            // SHA-1 (the node:crypto.createHmac set). BLAKE2/3 have
            // their own keyed modes that aren't classical HMAC and
            // are deliberately rejected here.
            expect(() => Hasher.hmac("payload", "key", { algorithm: DigestAlgorithm.Blake3 })).toThrow(UnsupportedAlgorithmError);
            expect(() => Hasher.hmac("payload", "key", { algorithm: DigestAlgorithm.Blake2b256 })).toThrow(UnsupportedAlgorithmError);
        });
    });

    describe("random surface", () => {
        test("randomBytes returns a Buffer of the requested length", () => {
            const result = Hasher.randomBytes(32);
            expect(Buffer.isBuffer(result)).toBe(true);
            expect(result.length).toBe(32);
        });

        test("randomBytes produces non-deterministic output between calls", () => {
            const first = Hasher.randomBytes(32);
            const second = Hasher.randomBytes(32);
            expect(first.equals(second)).toBe(false);
        });

        test("randomBytes throws RangeError for non-positive integers", () => {
            // Defensive boundary check — passing 0 or a negative is
            // a programmer error.
            expect(() => Hasher.randomBytes(0)).toThrow(RangeError);
            expect(() => Hasher.randomBytes(-1)).toThrow(RangeError);
            expect(() => Hasher.randomBytes(1.5)).toThrow(RangeError);
        });

        test("randomString defaults to base64url — URL-safe for tokens", () => {
            // base64url uses `-` and `_` instead of `+` and `/`, and
            // no padding. A token going into a URL must not contain
            // any of the unsafe characters.
            const result = Hasher.randomString(32);
            expect(result).toMatch(/^[A-Za-z0-9_-]+$/);
            expect(result).not.toContain("=");
        });

        test("randomString with hex encoding produces only hex characters", () => {
            const result = Hasher.randomString(32, DigestEncoding.Hex);
            expect(result).toMatch(/^[0-9a-f]+$/);
            expect(result.length).toBe(64); // 32 bytes -> 64 hex chars
        });

        test("randomUuid returns a UUID v4 string", () => {
            // crypto.randomUUID always produces version-4 UUIDs.
            // Pattern: 8-4-4-4-12 hex chars with version digit '4'
            // at position 14 and a [89ab] variant digit at position
            // 19.
            const id = Hasher.randomUuid();
            expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        });

        test("randomInt returns a value in the half-open range [min, max)", () => {
            // Sample several times to defend against a one-off
            // accidental boundary violation.
            for (let i = 0; i < 50; i++)
            {
                const value = Hasher.randomInt(10, 20);
                expect(value).toBeGreaterThanOrEqual(10);
                expect(value).toBeLessThan(20);
                expect(Number.isInteger(value)).toBe(true);
            }
        });

        test("randomInt throws for non-integer bounds", () => {
            expect(() => Hasher.randomInt(1.5, 10)).toThrow(RangeError);
            expect(() => Hasher.randomInt(0, 10.5)).toThrow(RangeError);
        });

        test("randomInt throws for negative bounds (node:crypto contract)", () => {
            expect(() => Hasher.randomInt(-1, 10)).toThrow(RangeError);
        });

        test("randomInt throws when min >= max (boundary degenerate case)", () => {
            // [10, 10) is empty — randomInt cannot pick a value.
            expect(() => Hasher.randomInt(10, 10)).toThrow(RangeError);
            expect(() => Hasher.randomInt(11, 10)).toThrow(RangeError);
        });
    });

    describe("token surface (generateToken + verifyToken)", () => {
        test("generateToken returns a base64url-encoded token and a hex-encoded SHA-512 hash of it", () => {
            // The digest is SHA-512 (not SHA-256) for the operational
            // reasons documented on `Hasher.generateToken` — faster on
            // 64-bit platforms, plus compliance optics. The choice is
            // not security-driven: both digests offer preimage
            // resistance well beyond any practical attack on a
            // 256-bit-entropy input. Pinning the algorithm here means
            // a silent switch back to SHA-256 (or accidental drift to
            // another digest) fails this test loudly.
            const { token, hash: storedHash } = Hasher.generateToken();
            expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
            expect(storedHash).toBe(Hasher.sha512(token));
            // SHA-512 hex output is 128 chars (64 bytes × 2). Pinning
            // the length too makes a regression where the digest
            // shrinks to SHA-256 (64 chars) caught immediately.
            expect(storedHash.length).toBe(128);
        });

        test("generateToken's default produces a 32-byte token (43 base64url chars before padding strip)", () => {
            const { token } = Hasher.generateToken();
            // 32 bytes -> 43 base64url chars (no padding).
            expect(token.length).toBe(43);
        });

        test("generateToken respects an explicit byte length", () => {
            // 64 bytes -> ceil(64 / 3 * 4) = 86 chars without padding.
            const { token } = Hasher.generateToken({ bytes: 64 });
            expect(token.length).toBe(86);
        });

        test("verifyToken returns true for the genuine token", () => {
            const { token, hash: storedHash } = Hasher.generateToken();
            expect(Hasher.verifyToken(token, storedHash)).toBe(true);
        });

        test("verifyToken returns false when the submitted token has been altered", () => {
            const { token, hash: storedHash } = Hasher.generateToken();
            // Flip one character in a way that produces a still-valid
            // base64url string of the same length.
            const altered = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
            expect(Hasher.verifyToken(altered, storedHash)).toBe(false);
        });

        test("verifyToken returns false (does not throw) when the stored hash is a different length", () => {
            // Length-safety: a truncated stored hash must collapse
            // to `false`, not error out.
            const { token } = Hasher.generateToken();
            expect(Hasher.verifyToken(token, "abc")).toBe(false);
        });
    });

    describe("generateHmacKey", () => {
        test("returns a 256-bit secret KeyObject by default", async () => {
            const key = await Hasher.generateHmacKey();
            expect(key.type).toBe("secret");
            expect(key.symmetricKeySize).toBe(32);
        });

        test("respects the requested bit size (384 -> 48 bytes; 512 -> 64 bytes)", async () => {
            const k384 = await Hasher.generateHmacKey(384);
            const k512 = await Hasher.generateHmacKey(512);
            expect(k384.symmetricKeySize).toBe(48);
            expect(k512.symmetricKeySize).toBe(64);
        });

        test("a KeyObject from generateHmacKey is accepted by Hasher.hmac", async () => {
            // Closes the loop on the typed-key story — the generated
            // key is the right shape for the hmac surface to
            // consume.
            const key = await Hasher.generateHmacKey();
            expect(() => Hasher.hmac("payload", key)).not.toThrow();
        });
    });

    describe("legacy-warning behaviour around the config probe (regression — bare catch absorbed too much)", () => {
        // The bare `try { config(...) } catch { /* fall through */ }`
        // pattern in `maybeWarnLegacy` used to absorb every error from
        // the config helper, not just the documented pre-boot case. It
        // was rewritten to `if (config.isBound() === true) { try { ... } }`
        // with a defensive `console.warn` on the inner catch, so the
        // pre-boot path is silent-fall-through (the intended behaviour)
        // and any unexpected throw becomes loud-by-default.
        //
        // These tests pin the structural property: the legacy digest
        // calls must remain callable in both states without throwing.
        // We don't assert on the one-shot warning's firing here
        // because `warnedLegacyAlgorithms` is a process-shared Set
        // and other tests in this file may have already triggered it
        // for md5/sha1 — the value of these cases is the no-throw
        // contract across the boot boundary, not the count of warns.

        afterEach(() => {
            // Every test in this describe touches the global config
            // slot; clear it after so the rest of the suite isn't
            // coupled to the order we ran.
            clearGlobalConfigState();
        });

        test("Hasher.md5 succeeds when called BEFORE the ConfigRepository is bound (legitimate pre-boot path)", () => {
            // Pre-fix: the bare catch made this work by accident.
            // Post-fix: the `config.isBound() === false` branch makes
            // it work by design, with no exception thrown and no
            // try/catch in the hot path.
            clearGlobalConfigState();
            expect(() => Hasher.md5("hello")).not.toThrow();
        });

        test("Hasher.sha1 succeeds when called BEFORE the ConfigRepository is bound (legitimate pre-boot path)", () => {
            // Symmetric coverage — the warning path is shared between
            // every legacy algorithm, so confirm sha1 routes through
            // the same probe.
            clearGlobalConfigState();
            expect(() => Hasher.sha1("hello")).not.toThrow();
        });

        test("Hasher.md5 succeeds when called AFTER the ConfigRepository is bound with legacyWarnings = false", () => {
            // The post-boot suppression path: a bound repository
            // resolves `hashing.legacyWarnings = false` and the
            // warning is suppressed. We don't assert the warning
            // count (process-global Set), but the call must still
            // produce the expected digest length.
            const repository = installTestConfigRepository();
            repository.register("hashing", { legacyWarnings: false });

            expect(Hasher.md5("hello")).toHaveLength(32);
        });

        test("Hasher.md5 succeeds when called AFTER the ConfigRepository is bound with legacyWarnings = true (the loud-by-default state)", () => {
            // The post-boot loud path: bound repository, warnings
            // enabled. Same no-throw contract as the suppressed
            // variant — the only difference is whether the warning
            // would fire (which we don't assert on here, see comment
            // at top of describe block).
            const repository = installTestConfigRepository();
            repository.register("hashing", { legacyWarnings: true });

            expect(Hasher.md5("hello")).toHaveLength(32);
        });
    });
});
