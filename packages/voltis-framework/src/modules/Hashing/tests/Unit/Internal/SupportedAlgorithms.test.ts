import { describe, expect, test } from "bun:test";

import { SupportedAlgorithms } from "@voltis/modules/Hashing/Internal/SupportedAlgorithms";
import { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";

describe("SupportedAlgorithms", () => {
    describe("isDigestSupported (the type-guard at every Hasher boundary)", () => {
        test("recognises every member of DigestAlgorithm — the guard must agree with the type contract", () => {
            // Drift between the union and this guard would let a value
            // pass type-checking and then be rejected at runtime (or
            // vice versa). Keep them in lock-step.
            for (const algorithm of Object.values(DigestAlgorithm))
            {
                expect(SupportedAlgorithms.isDigestSupported(algorithm)).toBe(true);
            }
        });

        test("rejects unknown names — including realistic-sounding ones we don't ship", () => {
            // The point of this test is to catch a future contributor
            // accidentally widening the set without thinking. Each
            // candidate here is plausibly something a user might
            // reach for; none are in the supported set today.
            expect(SupportedAlgorithms.isDigestSupported("ripemd160")).toBe(false);
            expect(SupportedAlgorithms.isDigestSupported("sha224")).toBe(false);
            expect(SupportedAlgorithms.isDigestSupported("blake3-256")).toBe(false);
            expect(SupportedAlgorithms.isDigestSupported("keccak256")).toBe(false);
        });

        test("rejects the empty string and obvious garbage", () => {
            // The boundary case where userland config arrives as a
            // raw string from env or a typo'd config value.
            expect(SupportedAlgorithms.isDigestSupported("")).toBe(false);
            expect(SupportedAlgorithms.isDigestSupported("not-a-real-hash")).toBe(false);
            // Casing matters — Bun.CryptoHasher is case-sensitive.
            expect(SupportedAlgorithms.isDigestSupported("SHA256")).toBe(false);
            expect(SupportedAlgorithms.isDigestSupported("Sha256")).toBe(false);
        });
    });

    describe("isHmacCompatible — narrower than isDigestSupported", () => {
        test("accepts the SHA family + the two legacy algorithms (everything node:crypto.createHmac supports)", () => {
            expect(SupportedAlgorithms.isHmacCompatible(DigestAlgorithm.Sha256)).toBe(true);
            expect(SupportedAlgorithms.isHmacCompatible(DigestAlgorithm.Sha384)).toBe(true);
            expect(SupportedAlgorithms.isHmacCompatible(DigestAlgorithm.Sha512)).toBe(true);
            expect(SupportedAlgorithms.isHmacCompatible(DigestAlgorithm.Md5)).toBe(true);
            expect(SupportedAlgorithms.isHmacCompatible(DigestAlgorithm.Sha1)).toBe(true);
        });

        test("rejects BLAKE2 / BLAKE3 — they have their own keyed modes that aren't classical HMAC", () => {
            // BLAKE2 keyed mode and BLAKE3 KMAC behave differently
            // from HMAC and shouldn't share the surface. The
            // hmac/verifyHmac code path will throw
            // UnsupportedAlgorithmError when those are passed.
            expect(SupportedAlgorithms.isHmacCompatible(DigestAlgorithm.Blake2b256)).toBe(false);
            expect(SupportedAlgorithms.isHmacCompatible(DigestAlgorithm.Blake2b512)).toBe(false);
            expect(SupportedAlgorithms.isHmacCompatible(DigestAlgorithm.Blake3)).toBe(false);
        });
    });

    describe("isLegacy — drives the one-shot warning in Hasher", () => {
        test("flags MD5 and SHA-1 as legacy", () => {
            expect(SupportedAlgorithms.isLegacy(DigestAlgorithm.Md5)).toBe(true);
            expect(SupportedAlgorithms.isLegacy(DigestAlgorithm.Sha1)).toBe(true);
        });

        test("does NOT flag SHA-2 family, BLAKE2, or BLAKE3 — those are the recommended algorithms", () => {
            // Misclassifying a current algorithm as legacy would
            // produce a noisy false-alarm warning on every login —
            // worth pinning.
            expect(SupportedAlgorithms.isLegacy(DigestAlgorithm.Sha256)).toBe(false);
            expect(SupportedAlgorithms.isLegacy(DigestAlgorithm.Sha384)).toBe(false);
            expect(SupportedAlgorithms.isLegacy(DigestAlgorithm.Sha512)).toBe(false);
            expect(SupportedAlgorithms.isLegacy(DigestAlgorithm.Blake2b256)).toBe(false);
            expect(SupportedAlgorithms.isLegacy(DigestAlgorithm.Blake2b512)).toBe(false);
            expect(SupportedAlgorithms.isLegacy(DigestAlgorithm.Blake3)).toBe(false);
        });
    });

    describe("public list accessors (used in UnsupportedAlgorithmError messages)", () => {
        test("digestList returns every supported digest, sorted, so error messages render the full menu consistently", () => {
            const list = SupportedAlgorithms.digestList();
            expect(list.length).toBe(Object.keys(DigestAlgorithm).length);
            // Sorted so error messages don't depend on object iteration order.
            const sortedCopy = [...list].sort();
            expect(list).toEqual(sortedCopy);
            // Spot-check membership.
            expect(list).toContain("sha256");
            expect(list).toContain("blake3");
        });

        test("hmacList is the strict subset HMAC accepts, sorted", () => {
            const list = SupportedAlgorithms.hmacList();
            expect(list.length).toBe(5);
            expect(list).toContain("sha256");
            expect(list).toContain("md5");
            expect(list).not.toContain("blake3");
            expect(list).not.toContain("blake2b256");
        });
    });
});
