import { describe, expect, test } from "bun:test";

import { UnsupportedAlgorithmError } from "@voltis/modules/Hashing/Errors/UnsupportedAlgorithmError";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";

/**
 * RFC 5869 Appendix A — known-answer test vectors for HKDF-SHA-256.
 * These three cases are the canonical correctness anchor: if any
 * of them produces a different OKM, the implementation has
 * diverged from the standard and any system that relies on
 * cross-environment determinism (key rotation, derived-key
 * persistence, multi-process deployments) will silently produce
 * wrong bytes.
 *
 * Source: https://datatracker.ietf.org/doc/html/rfc5869#appendix-A
 */
const RFC_5869_TEST_CASE_1 = {
    ikmHex:      "0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b",
    saltHex:     "000102030405060708090a0b0c",
    infoHex:     "f0f1f2f3f4f5f6f7f8f9",
    length:      42,
    expectedOkm: "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
} as const;

const RFC_5869_TEST_CASE_2 = {
    // 80 bytes: 0x00..0x4f.
    ikmHex:
        "000102030405060708090a0b0c0d0e0f" +
        "101112131415161718191a1b1c1d1e1f" +
        "202122232425262728292a2b2c2d2e2f" +
        "303132333435363738393a3b3c3d3e3f" +
        "404142434445464748494a4b4c4d4e4f",
    // 80 bytes: 0x60..0xaf.
    saltHex:
        "606162636465666768696a6b6c6d6e6f" +
        "707172737475767778797a7b7c7d7e7f" +
        "808182838485868788898a8b8c8d8e8f" +
        "909192939495969798999a9b9c9d9e9f" +
        "a0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
    // 80 bytes: 0xb0..0xff.
    infoHex:
        "b0b1b2b3b4b5b6b7b8b9babbbcbdbebf" +
        "c0c1c2c3c4c5c6c7c8c9cacbcccdcecf" +
        "d0d1d2d3d4d5d6d7d8d9dadbdcdddedf" +
        "e0e1e2e3e4e5e6e7e8e9eaebecedeeef" +
        "f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff",
    length:      82,
    expectedOkm:
        "b11e398dc80327a1c8e7f78c596a4934" +
        "4f012eda2d4efad8a050cc4c19afa97c" +
        "59045a99cac7827271cb41c65e590e09" +
        "da3275600c2f09b8367793a9aca3db71" +
        "cc30c58179ec3e87c14c01d5c1f3434f" +
        "1d87",
} as const;

const RFC_5869_TEST_CASE_3 = {
    ikmHex:      "0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b",
    saltHex:     "",
    infoHex:     "",
    length:      42,
    expectedOkm: "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
} as const;

describe("Hasher.hkdf", () =>
{
    describe("RFC 5869 known-answer test vectors — the correctness anchor", () =>
    {
        // These three cases are the contract. The implementation
        // is correct HKDF-SHA-256 if and only if all three produce
        // their expected OKMs byte-for-byte. Any divergence is a
        // silent-data-corruption-class regression and must fail
        // loudly.

        test("Test Case 1: standard SHA-256 with 22-byte IKM, salt, and info", () =>
        {
            const ikm  = Buffer.from(RFC_5869_TEST_CASE_1.ikmHex,  "hex");
            const salt = Buffer.from(RFC_5869_TEST_CASE_1.saltHex, "hex");
            const info = Buffer.from(RFC_5869_TEST_CASE_1.infoHex, "hex");

            const okm = Hasher.hkdf(ikm, info, RFC_5869_TEST_CASE_1.length, { salt });

            expect(okm.toString("hex")).toBe(RFC_5869_TEST_CASE_1.expectedOkm);
            expect(okm.length).toBe(RFC_5869_TEST_CASE_1.length);
        });

        test("Test Case 2: SHA-256 with 80-byte IKM/salt/info and 82-byte output (cross-block expansion)", () =>
        {
            const ikm  = Buffer.from(RFC_5869_TEST_CASE_2.ikmHex,  "hex");
            const salt = Buffer.from(RFC_5869_TEST_CASE_2.saltHex, "hex");
            const info = Buffer.from(RFC_5869_TEST_CASE_2.infoHex, "hex");

            const okm = Hasher.hkdf(ikm, info, RFC_5869_TEST_CASE_2.length, { salt });

            expect(okm.toString("hex")).toBe(RFC_5869_TEST_CASE_2.expectedOkm);
            expect(okm.length).toBe(RFC_5869_TEST_CASE_2.length);
        });

        test("Test Case 3: SHA-256 with zero-length salt and zero-length info (default-salt path)", () =>
        {
            const ikm = Buffer.from(RFC_5869_TEST_CASE_3.ikmHex, "hex");

            const okm = Hasher.hkdf(ikm, "", RFC_5869_TEST_CASE_3.length);

            expect(okm.toString("hex")).toBe(RFC_5869_TEST_CASE_3.expectedOkm);
        });

        test("Test Case 3 produces the same OKM whether salt is omitted, an empty Buffer, or an empty string", () =>
        {
            // RFC 5869 §2.2 states "if not provided, [salt] is set
            // to a string of HashLen zeros". Our implementation
            // passes an empty buffer through to `hkdfSync`, which
            // applies the same default. All three legal call
            // shapes must produce the identical OKM.
            //
            // Note: passing `{ salt: undefined }` explicitly is
            // forbidden by the type contract (`exactOptionalPropertyTypes`
            // treats omission and explicit-undefined as distinct);
            // the implementation still handles that case defensively
            // for untyped-JS callers, but the typed API surface only
            // exposes the three shapes asserted here.
            const ikm = Buffer.from(RFC_5869_TEST_CASE_3.ikmHex, "hex");

            const omitted = Hasher.hkdf(ikm, "", RFC_5869_TEST_CASE_3.length);
            const emptyBuffer = Hasher.hkdf(ikm, "", RFC_5869_TEST_CASE_3.length, { salt: Buffer.alloc(0) });
            const emptyString = Hasher.hkdf(ikm, "", RFC_5869_TEST_CASE_3.length, { salt: "" });

            expect(omitted.toString("hex")).toBe(RFC_5869_TEST_CASE_3.expectedOkm);
            expect(emptyBuffer.toString("hex")).toBe(RFC_5869_TEST_CASE_3.expectedOkm);
            expect(emptyString.toString("hex")).toBe(RFC_5869_TEST_CASE_3.expectedOkm);
        });
    });

    describe("hash algorithm selection", () =>
    {
        // Restricted to SHA-2 variants by design — HKDF over MD5 or
        // SHA-1 is cryptographically suspect even when technically
        // valid; BLAKE2/3 are not HMAC-compatible. The rejection
        // path is part of the public contract.

        const ikm = Buffer.from("the-ikm", "utf8");

        test("defaults to SHA-256 when no hash option is provided", () =>
        {
            const defaultRun = Hasher.hkdf(ikm, "purpose", 32);
            const explicitRun = Hasher.hkdf(ikm, "purpose", 32, { hash: DigestAlgorithm.Sha256 });
            expect(defaultRun.equals(explicitRun)).toBe(true);
        });

        test("SHA-384 produces a 32-byte output deterministically and differs from SHA-256 for the same inputs", () =>
        {
            const sha256Output = Hasher.hkdf(ikm, "purpose", 32);
            const sha384Output = Hasher.hkdf(ikm, "purpose", 32, { hash: DigestAlgorithm.Sha384 });

            expect(sha384Output.length).toBe(32);
            // Different underlying PRF → different output for same
            // logical inputs. Locks in that the hash option is
            // actually plumbed through to the HKDF call.
            expect(sha256Output.equals(sha384Output)).toBe(false);
        });

        test("SHA-512 produces a 32-byte output deterministically and differs from SHA-256 / SHA-384", () =>
        {
            const sha256Output = Hasher.hkdf(ikm, "purpose", 32);
            const sha384Output = Hasher.hkdf(ikm, "purpose", 32, { hash: DigestAlgorithm.Sha384 });
            const sha512Output = Hasher.hkdf(ikm, "purpose", 32, { hash: DigestAlgorithm.Sha512 });

            expect(sha512Output.length).toBe(32);
            expect(sha512Output.equals(sha256Output)).toBe(false);
            expect(sha512Output.equals(sha384Output)).toBe(false);
        });

        const unsupportedHashes = [
            DigestAlgorithm.Sha1,
            DigestAlgorithm.Md5,
            DigestAlgorithm.Blake2b256,
            DigestAlgorithm.Blake2b512,
            DigestAlgorithm.Blake3,
        ] as const;

        for (const hash of unsupportedHashes)
        {
            test(`rejects ${hash} with UnsupportedAlgorithmError naming the SHA-2 variants as supported`, () =>
            {
                let thrown: unknown = null;
                try { Hasher.hkdf(ikm, "purpose", 32, { hash }); }
                catch (error) { thrown = error; }

                expect(thrown).toBeInstanceOf(UnsupportedAlgorithmError);
                const unsupported = thrown as UnsupportedAlgorithmError;
                expect(unsupported.algorithm).toBe(hash);
                expect(unsupported.supported).toEqual([
                    DigestAlgorithm.Sha256,
                    DigestAlgorithm.Sha384,
                    DigestAlgorithm.Sha512,
                ]);
            });
        }
    });

    describe("output length validation", () =>
    {
        const ikm = Buffer.from("the-ikm", "utf8");

        test("length of 1 succeeds — the minimum positive integer", () =>
        {
            const okm = Hasher.hkdf(ikm, "purpose", 1);
            expect(okm.length).toBe(1);
        });

        test("length of 0 throws RangeError citing the positive-integer requirement", () =>
        {
            expect(() => Hasher.hkdf(ikm, "purpose", 0))
                .toThrow(new RangeError("Hasher.hkdf: 'length' must be a positive integer, got 0"));
        });

        test("negative length throws RangeError", () =>
        {
            expect(() => Hasher.hkdf(ikm, "purpose", -1))
                .toThrow(RangeError);
        });

        test("non-integer length (1.5) throws RangeError — guards against silent rounding inside node:crypto", () =>
        {
            expect(() => Hasher.hkdf(ikm, "purpose", 1.5))
                .toThrow(RangeError);
        });

        test("NaN length throws RangeError", () =>
        {
            expect(() => Hasher.hkdf(ikm, "purpose", Number.NaN))
                .toThrow(RangeError);
        });

        test("Infinity length throws RangeError", () =>
        {
            expect(() => Hasher.hkdf(ikm, "purpose", Number.POSITIVE_INFINITY))
                .toThrow(RangeError);
        });

        test("SHA-256: length of 8160 (255 * HashLen) is at the RFC 5869 cap and succeeds", () =>
        {
            const okm = Hasher.hkdf(ikm, "purpose", 255 * 32);
            expect(okm.length).toBe(255 * 32);
        });

        test("SHA-256: length of 8161 (one byte above the cap) throws RangeError naming the algorithm and cap", () =>
        {
            let thrown: unknown = null;
            try { Hasher.hkdf(ikm, "purpose", 255 * 32 + 1); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(RangeError);
            const message = (thrown as RangeError).message;
            // The error message should make the cap discoverable —
            // include the actual bytes, the cap, and the algorithm.
            expect(message).toContain("8161");
            expect(message).toContain("8160");
            expect(message).toContain("sha256");
        });

        test("SHA-384: length cap of 255 * 48 = 12240 is enforced (one byte above throws)", () =>
        {
            const atCap = Hasher.hkdf(ikm, "purpose", 255 * 48, { hash: DigestAlgorithm.Sha384 });
            expect(atCap.length).toBe(255 * 48);

            expect(() => Hasher.hkdf(ikm, "purpose", 255 * 48 + 1, { hash: DigestAlgorithm.Sha384 }))
                .toThrow(RangeError);
        });

        test("SHA-512: length cap of 255 * 64 = 16320 is enforced (one byte above throws)", () =>
        {
            const atCap = Hasher.hkdf(ikm, "purpose", 255 * 64, { hash: DigestAlgorithm.Sha512 });
            expect(atCap.length).toBe(255 * 64);

            expect(() => Hasher.hkdf(ikm, "purpose", 255 * 64 + 1, { hash: DigestAlgorithm.Sha512 }))
                .toThrow(RangeError);
        });
    });

    describe("input keying material — string and Buffer parity", () =>
    {
        test("accepts IKM as a string", () =>
        {
            const result = Hasher.hkdf("string-ikm", "purpose", 32);
            expect(result.length).toBe(32);
        });

        test("accepts IKM as a Buffer", () =>
        {
            const result = Hasher.hkdf(Buffer.from("buffer-ikm", "utf8"), "purpose", 32);
            expect(result.length).toBe(32);
        });

        test("string IKM and its UTF-8 Buffer equivalent produce byte-identical output", () =>
        {
            const stringRun = Hasher.hkdf("identical-ikm", "purpose", 32);
            const bufferRun = Hasher.hkdf(Buffer.from("identical-ikm", "utf8"), "purpose", 32);
            expect(stringRun.equals(bufferRun)).toBe(true);
        });

        test("different IKMs produce different output for the same info — IKM is the security boundary", () =>
        {
            const first  = Hasher.hkdf("ikm-one", "purpose", 32);
            const second = Hasher.hkdf("ikm-two", "purpose", 32);
            expect(first.equals(second)).toBe(false);
        });
    });

    describe("info parameter — purpose isolation property", () =>
    {
        // The fundamental promise of HKDF: different info strings
        // produce cryptographically independent outputs from the
        // same IKM. This is the property the Encryption module
        // relies on for per-purpose key derivation.

        const ikm = Buffer.from("shared-root-secret", "utf8");

        test("accepts info as a string", () =>
        {
            const result = Hasher.hkdf(ikm, "string-info", 32);
            expect(result.length).toBe(32);
        });

        test("accepts info as a Buffer", () =>
        {
            const result = Hasher.hkdf(ikm, Buffer.from("buffer-info", "utf8"), 32);
            expect(result.length).toBe(32);
        });

        test("accepts empty info (RFC 5869 explicitly allows this)", () =>
        {
            const result = Hasher.hkdf(ikm, "", 32);
            expect(result.length).toBe(32);
        });

        test("string info and its UTF-8 Buffer equivalent produce byte-identical output", () =>
        {
            const stringRun = Hasher.hkdf(ikm, "purpose:string", 32);
            const bufferRun = Hasher.hkdf(ikm, Buffer.from("purpose:string", "utf8"), 32);
            expect(stringRun.equals(bufferRun)).toBe(true);
        });

        test("different info strings produce cryptographically independent output from the same IKM (key-isolation property)", () =>
        {
            // The property the Encryption module's per-purpose
            // derivation relies on. If this fails, two purposes
            // would share derived key material — a silent security
            // bug.
            const encryption = Hasher.hkdf(ikm, "voltis.encryption:default", 32);
            const session    = Hasher.hkdf(ikm, "voltis.session:signing",   32);
            const csrf       = Hasher.hkdf(ikm, "voltis.csrf:token",        32);

            expect(encryption.equals(session)).toBe(false);
            expect(encryption.equals(csrf)).toBe(false);
            expect(session.equals(csrf)).toBe(false);
        });

        test("info of exactly 1024 bytes succeeds — the size cap is inclusive of the limit", () =>
        {
            // The cap mirrors `node:crypto.hkdfSync`'s own limit on
            // the `info` parameter. Anything at or below it is
            // accepted; one byte above throws before reaching node.
            const oneKibibyte = Buffer.alloc(1024, 0x42);
            const result = Hasher.hkdf(ikm, oneKibibyte, 32);
            expect(result.length).toBe(32);
        });

        test("info of 1025 bytes throws RangeError naming the actual size — surfaces the limit before node:crypto's less-clear error", () =>
        {
            const tooLarge = Buffer.alloc(1025, 0x42);
            let thrown: unknown = null;
            try { Hasher.hkdf(ikm, tooLarge, 32); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(RangeError);
            const message = (thrown as RangeError).message;
            expect(message).toContain("1024 bytes");
            expect(message).toContain(String(tooLarge.length));
        });
    });

    describe("salt parameter", () =>
    {
        const ikm = Buffer.from("the-ikm", "utf8");
        const info = "purpose";

        test("accepts salt as a string (UTF-8)", () =>
        {
            const result = Hasher.hkdf(ikm, info, 32, { salt: "string-salt" });
            expect(result.length).toBe(32);
        });

        test("accepts salt as a Buffer", () =>
        {
            const result = Hasher.hkdf(ikm, info, 32, { salt: Buffer.from("buffer-salt", "utf8") });
            expect(result.length).toBe(32);
        });

        test("string salt and its UTF-8 Buffer equivalent produce byte-identical output", () =>
        {
            const stringRun = Hasher.hkdf(ikm, info, 32, { salt: "identical-salt" });
            const bufferRun = Hasher.hkdf(ikm, info, 32, { salt: Buffer.from("identical-salt", "utf8") });
            expect(stringRun.equals(bufferRun)).toBe(true);
        });

        test("different salts produce different output for the same IKM and info", () =>
        {
            const withSaltA = Hasher.hkdf(ikm, info, 32, { salt: "salt-a" });
            const withSaltB = Hasher.hkdf(ikm, info, 32, { salt: "salt-b" });
            expect(withSaltA.equals(withSaltB)).toBe(false);
        });

        test("present salt produces different output from no salt — proves salt is plumbed through, not ignored", () =>
        {
            const noSalt   = Hasher.hkdf(ikm, info, 32);
            const withSalt = Hasher.hkdf(ikm, info, 32, { salt: "explicit-salt" });
            expect(noSalt.equals(withSalt)).toBe(false);
        });
    });

    describe("determinism — same inputs always produce the same output", () =>
    {
        // Determinism is the property that lets HKDF be used for
        // key derivation across processes and across restarts —
        // every consumer of the same (ikm, info, length, salt,
        // hash) must arrive at the same key bytes.

        test("calling hkdf twice with identical arguments produces byte-identical output", () =>
        {
            const ikm  = Buffer.from("repeat-test-ikm", "utf8");
            const info = "repeat-test-info";

            const first  = Hasher.hkdf(ikm, info, 64);
            const second = Hasher.hkdf(ikm, info, 64);

            expect(first.equals(second)).toBe(true);
        });

        test("derivation is independent of intervening calls — no shared state across invocations", () =>
        {
            // If hkdf accidentally relied on a shared mutable
            // counter or cache, repeated calls under different
            // inputs in between could change later outputs. They
            // must not.
            const ikm = Buffer.from("a-key", "utf8");

            const baseline = Hasher.hkdf(ikm, "purpose-a", 32);

            // Intervening calls under different inputs:
            Hasher.hkdf(ikm, "purpose-b", 32);
            Hasher.hkdf(Buffer.from("different-key", "utf8"), "purpose-c", 32);
            Hasher.hkdf(ikm, "purpose-a", 64); // different length

            const repeat = Hasher.hkdf(ikm, "purpose-a", 32);

            expect(baseline.equals(repeat)).toBe(true);
        });
    });
});
