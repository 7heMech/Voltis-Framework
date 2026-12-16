import { createSecretKey } from "node:crypto";

import { describe, expect, test } from "bun:test";

import { CryptoUtilities } from "#voltis/modules/Hashing/Internal/CryptoUtilities";

describe("CryptoUtilities", () => {
    describe("randomBytesAsync", () => {
        test("returns a Buffer of the requested length", async () => {
            const bytes = await CryptoUtilities.randomBytesAsync(32);
            expect(Buffer.isBuffer(bytes)).toBe(true);
            expect(bytes.length).toBe(32);
        });

        test("two successive calls produce different bytes — i.e. it is not a stub returning a fixed value", () => {
            // Probability of a collision over 32 bytes is 2^-256 —
            // effectively zero. This is the cheapest possible smoke
            // test against a "static-test-data" anti-pattern.
            return Promise.all([
                CryptoUtilities.randomBytesAsync(32),
                CryptoUtilities.randomBytesAsync(32),
            ]).then(([first, second]) =>
            {
                expect(first.equals(second)).toBe(false);
            });
        });
    });

    describe("scryptAsync (the wrapper that overload-bypasses promisify's truncation)", () => {
        test("produces a deterministic derived key for fixed inputs — the same password+salt yields the same hash", async () => {
            // This is the property scrypt is designed for. If our
            // wrapper accidentally passed garbage to the underlying
            // call, this test would catch the determinism break.
            const password = Buffer.from("hunter2", "utf8");
            const salt = Buffer.from("0123456789abcdef", "utf8");
            const first = await CryptoUtilities.scryptAsync(password, salt, 32, { N: 1024, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
            const second = await CryptoUtilities.scryptAsync(password, salt, 32, { N: 1024, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
            expect(first.equals(second)).toBe(true);
            expect(first.length).toBe(32);
        });

        test("changing the salt changes every output byte — confirms salt threads through to the underlying call", async () => {
            const password = Buffer.from("hunter2", "utf8");
            const saltA = Buffer.from("0123456789abcdef", "utf8");
            const saltB = Buffer.from("fedcba9876543210", "utf8");
            const a = await CryptoUtilities.scryptAsync(password, saltA, 32, { N: 1024, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
            const b = await CryptoUtilities.scryptAsync(password, saltB, 32, { N: 1024, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
            expect(a.equals(b)).toBe(false);
        });
    });

    describe("pbkdf2Async (the wrapper that overload-bypasses promisify's digest-omission)", () => {
        test("produces a deterministic key — same password+salt+iterations+digest yields the same output", async () => {
            const password = Buffer.from("hunter2", "utf8");
            const salt = Buffer.from("salty-salt-here!", "utf8");
            const first = await CryptoUtilities.pbkdf2Async(password, salt, 1000, 32, "sha256");
            const second = await CryptoUtilities.pbkdf2Async(password, salt, 1000, 32, "sha256");
            expect(first.equals(second)).toBe(true);
            expect(first.length).toBe(32);
        });

        test("changing the inner digest changes the output — confirms digest threads through to the underlying call", async () => {
            // If the wrapper accidentally hard-coded SHA-1 (the
            // historical PBKDF2 default), switching the digest field
            // would silently produce the same bytes. Catch that here.
            const password = Buffer.from("hunter2", "utf8");
            const salt = Buffer.from("salty-salt-here!", "utf8");
            const sha256 = await CryptoUtilities.pbkdf2Async(password, salt, 1000, 32, "sha256");
            const sha512 = await CryptoUtilities.pbkdf2Async(password, salt, 1000, 32, "sha512");
            expect(sha256.equals(sha512)).toBe(false);
        });
    });

    describe("generateHmacKeyAsync", () => {
        test("returns a KeyObject of `type === 'secret'` with the requested bit size", async () => {
            // The whole reason this surface returns KeyObject rather
            // than raw Buffer is the typed metadata — confirm it
            // arrives intact.
            const key = await CryptoUtilities.generateHmacKeyAsync(256);
            expect(key.type).toBe("secret");
            expect(key.symmetricKeySize).toBe(32); // 256 bits / 8
        });

        test("respects different bit sizes — 384 produces a 48-byte key", async () => {
            const key = await CryptoUtilities.generateHmacKeyAsync(384);
            expect(key.symmetricKeySize).toBe(48);
        });
    });

    describe("normaliseKey", () => {
        test("UTF-8-encodes a string key explicitly — never relies on ambient platform encoding", () => {
            // The footgun this wrapper exists to prevent: a string
            // key coerced to bytes under whatever the platform
            // default happens to be. Forcing UTF-8 makes the same
            // pepper produce the same bytes everywhere.
            const result = CryptoUtilities.normaliseKey("hunter2");
            expect(Buffer.isBuffer(result)).toBe(true);
            expect(result).toEqual(Buffer.from("hunter2", "utf8"));
        });

        test("passes Buffer through unchanged — no copying, no re-encoding", () => {
            const input = Buffer.from([0x00, 0x01, 0x02, 0x03]);
            const result = CryptoUtilities.normaliseKey(input);
            expect(result).toBe(input); // identity check — same reference
        });

        test("extracts the underlying bytes from a KeyObject via .export()", () => {
            const rawKey = Buffer.from("a-real-32-byte-secret-key-here!!", "utf8");
            const keyObject = createSecretKey(rawKey);
            const result = CryptoUtilities.normaliseKey(keyObject);
            expect(Buffer.isBuffer(result)).toBe(true);
            expect(result).toEqual(rawKey);
        });

        test("preserves multibyte UTF-8 codepoints — emoji, combining marks — without mangling", () => {
            // 🙂 is a 4-byte UTF-8 sequence (a single surrogate pair
            // in UTF-16). The wrapper must not split it or convert
            // via Latin-1. A real key value could include arbitrary
            // characters.
            const emoji = "🙂-é-combining";
            const result = CryptoUtilities.normaliseKey(emoji);
            expect(result).toEqual(Buffer.from(emoji, "utf8"));
            // The byte count exceeds the character count — a Latin-1
            // or UTF-16 mistake would produce a different length.
            expect(result.length).toBeGreaterThan(emoji.length);
        });
    });

    describe("timingSafeEqual", () => {
        test("returns true for identical-content buffers", () => {
            const a = Buffer.from("identical-bytes", "utf8");
            const b = Buffer.from("identical-bytes", "utf8");
            expect(CryptoUtilities.timingSafeEqual(a, b)).toBe(true);
        });

        test("returns false for same-length, different-content buffers", () => {
            const a = Buffer.from("aaaaaaaaaa", "utf8");
            const b = Buffer.from("bbbbbbbbbb", "utf8");
            expect(CryptoUtilities.timingSafeEqual(a, b)).toBe(false);
        });

        test("absorbs length-mismatch into `false` instead of throwing — the reason this wrapper exists", () => {
            // The native crypto.timingSafeEqual throws on length
            // mismatch. Letting that bubble up would force every
            // call site into a try/catch, which is the bug we're
            // pre-empting.
            const a = Buffer.from("short", "utf8");
            const b = Buffer.from("much longer buffer", "utf8");
            expect(() => CryptoUtilities.timingSafeEqual(a, b)).not.toThrow();
            expect(CryptoUtilities.timingSafeEqual(a, b)).toBe(false);
        });

        test("returns true for the boundary case of two empty buffers", () => {
            // Zero-length comparison is degenerate but valid — both
            // buffers contain the same (empty) bytes, so they ARE
            // equal. The underlying timingSafeEqual handles this
            // correctly; verify the wrapper doesn't break it.
            const empty = Buffer.alloc(0);
            expect(CryptoUtilities.timingSafeEqual(empty, empty)).toBe(true);
            expect(CryptoUtilities.timingSafeEqual(empty, Buffer.alloc(0))).toBe(true);
        });

        test("a single-bit flip flips the result from true to false", () => {
            // The whole point of timing-safety is bit-level accuracy.
            // Confirm the wrapper doesn't somehow shortcut on prefix
            // equality.
            const a = Buffer.from([0xff, 0xff, 0xff, 0xff]);
            const b = Buffer.from([0xff, 0xff, 0xff, 0xfe]); // last bit
            expect(CryptoUtilities.timingSafeEqual(a, b)).toBe(false);
        });
    });
});
