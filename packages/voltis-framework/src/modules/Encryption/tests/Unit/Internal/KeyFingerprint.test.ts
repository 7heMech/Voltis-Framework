import { describe, expect, test } from "bun:test";

import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { KeyFingerprint } from "@voltis/modules/Encryption/Internal/KeyFingerprint";

describe("KeyFingerprint", () =>
{
    describe("FINGERPRINT_LENGTH_HEX constant", () =>
    {
        test("exposes the v1 fingerprint length of 16 hex characters (64 bits)", () =>
        {
            // The constant is the single source of truth shared
            // between this class and the PayloadSerializer's
            // structural validation. If it ever drifts, both
            // sides break. 16 hex chars = 8 bytes = 64 bits —
            // chosen so per-pair collision probability is
            // mathematically negligible (~2⁻⁶⁴).
            expect(KeyFingerprint.FINGERPRINT_LENGTH_HEX).toBe(16);
        });
    });

    describe("compute", () =>
    {
        test("returns a hex string of exactly FINGERPRINT_LENGTH_HEX characters", () =>
        {
            const material = Buffer.from("a-32-byte-root-key-material-aaaa", "utf8");
            const kid = KeyFingerprint.compute(material);

            expect(typeof kid).toBe("string");
            expect(kid.length).toBe(KeyFingerprint.FINGERPRINT_LENGTH_HEX);
            // Hex regex — every character must be 0-9 a-f.
            expect(kid).toMatch(/^[0-9a-f]+$/);
        });

        test("is the first 16 hex chars of SHA-256(material) — pinned against an independent SHA-256 computation", () =>
        {
            // Recomputing SHA-256 independently and slicing to 16
            // chars is the contract. If the implementation ever
            // switched to a different hash, this would fail.
            const material = Buffer.from("the-root-key-bytes", "utf8");
            const expectedSha256 = Hasher.sha256(material);
            const expectedKid = expectedSha256.slice(0, 16);

            expect(KeyFingerprint.compute(material)).toBe(expectedKid);
        });

        test("is deterministic — repeated calls on the same material produce identical fingerprints", () =>
        {
            const material = Buffer.from("identical-material", "utf8");
            const first  = KeyFingerprint.compute(material);
            const second = KeyFingerprint.compute(material);
            expect(first).toBe(second);
        });

        test("different materials produce different fingerprints (with overwhelming probability)", () =>
        {
            // The qualifier is technically still required — even at
            // 64 bits, distinct inputs *could* in principle collide
            // — but the probability is ≈ 2⁻⁶⁴ (~1 in 18 quintillion),
            // which is the universally-accepted "stop worrying"
            // threshold for non-cryptographic identifiers. No
            // realistic APP_PREVIOUS_KEYS list will ever exhibit a
            // collision; the qualifier survives in the test name
            // for taxonomic honesty about truncated-hash semantics
            // rather than as a real operational concern.
            //
            // For these two specific fixtures the property holds
            // (the implementation has been run and the outputs
            // verified to differ). The test acts as a regression
            // guard on the truncation strategy: a bug that returned
            // a constant, hashed only the buffer's length, or
            // accidentally bucketed by input prefix would fail
            // here even though those bugs would also "compile and
            // run".
            const materialA = Buffer.from("material-alpha", "utf8");
            const materialB = Buffer.from("material-beta",  "utf8");
            expect(KeyFingerprint.compute(materialA)).not.toBe(KeyFingerprint.compute(materialB));
        });

        test("accepts an empty buffer and returns a 16-char hex fingerprint of the empty-string SHA-256", () =>
        {
            // Edge case — defensive against any caller that
            // somehow passes a zero-length buffer. SHA-256 of
            // empty input is a well-known value
            // (e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855),
            // so the first 16 chars are "e3b0c44298fc1c14".
            expect(KeyFingerprint.compute(Buffer.alloc(0))).toBe("e3b0c44298fc1c14");
        });
    });
});
