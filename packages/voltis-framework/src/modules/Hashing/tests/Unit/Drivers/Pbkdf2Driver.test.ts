import { describe, expect, test } from "bun:test";

import { Pbkdf2Driver } from "#voltis/modules/Hashing/Drivers/Pbkdf2Driver";
import type { Pbkdf2Config } from "#voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import { Pbkdf2Digest } from "#voltis/modules/Hashing/Types/Pbkdf2Digest";

function makeDriver(overrides: Partial<Pbkdf2Config> = {}): Pbkdf2Driver
{
    // 1000 iterations is far below the OWASP minimum (600,000) but
    // fine for tests — we're verifying the wiring, not the security
    // posture of the params.
    return new Pbkdf2Driver({
        iterations: 1000,
        keyLength: 32,
        digest: "sha256",
        ...overrides,
    });
}

describe("Pbkdf2Driver", () => {
    describe("algorithm identity", () => {
        test("advertises the Pbkdf2 token", () => {
            expect(makeDriver().algorithm).toBe(HashAlgorithm.Pbkdf2);
        });
    });

    describe("make → verify roundtrip", () => {
        test("make produces a $pbkdf2-<digest>$ PHC string carrying the iteration count", async () => {
            const driver = makeDriver({ iterations: 1000, digest: "sha256" });
            const stored = await driver.make(Buffer.from("hunter2", "utf8"));
            expect(stored).toMatch(/^\$pbkdf2-sha256\$i=1000\$/);
        });

        test("verify accepts the same plaintext used in make", async () => {
            const driver = makeDriver();
            const input = Buffer.from("hunter2", "utf8");
            const stored = await driver.make(input);
            await expect(driver.verify(input, stored)).resolves.toBe(true);
        });

        test("verify rejects a different plaintext", async () => {
            const driver = makeDriver();
            const stored = await driver.make(Buffer.from("hunter2", "utf8"));
            await expect(driver.verify(Buffer.from("hunter3", "utf8"), stored)).resolves.toBe(false);
        });

        test("verify returns false (does not throw) on malformed input", async () => {
            const driver = makeDriver();
            await expect(driver.verify(Buffer.from("test", "utf8"), "$pbkdf2-sha256$broken")).resolves.toBe(false);
        });

        test("each PBKDF2 variant (sha256, sha384, sha512) round-trips correctly", async () => {
            // We accept all three SHA-2 digests; the driver should
            // produce and verify them all without confusion.
            const digests: Pbkdf2Digest[] = [Pbkdf2Digest.Sha256, Pbkdf2Digest.Sha384, Pbkdf2Digest.Sha512];
            for (const digest of digests)
            {
                const driver = makeDriver({ digest });
                const stored = await driver.make(Buffer.from("password", "utf8"));
                expect(stored).toMatch(new RegExp(`^\\$pbkdf2-${digest}\\$`));
                await expect(driver.verify(Buffer.from("password", "utf8"), stored)).resolves.toBe(true);
            }
        });

        test("successive make() calls produce different hashes — fresh salt per make", async () => {
            const driver = makeDriver();
            const input = Buffer.from("hunter2", "utf8");
            const [first, second] = await Promise.all([
                driver.make(input),
                driver.make(input),
            ]);
            expect(first).not.toBe(second);
        });
    });

    describe("needsRehash", () => {
        test("returns false when stored matches current parameters", async () => {
            const driver = makeDriver();
            const stored = await driver.make(Buffer.from("test", "utf8"));
            expect(driver.needsRehash(stored)).toBe(false);
        });

        test("returns true when stored uses fewer iterations than current", async () => {
            const weak = makeDriver({ iterations: 1000 });
            const stored = await weak.make(Buffer.from("test", "utf8"));
            const strong = makeDriver({ iterations: 2000 });
            expect(strong.needsRehash(stored)).toBe(true);
        });

        test("returns true when stored uses a different inner digest — sha256 vs sha512 is a semantic change", async () => {
            // The inner HMAC is part of the algorithm identity for
            // PBKDF2; switching it is meaningful and should trigger
            // a rehash even if iterations match.
            const sha256Driver = makeDriver({ digest: "sha256" });
            const stored = await sha256Driver.make(Buffer.from("test", "utf8"));
            const sha512Driver = makeDriver({ digest: "sha512" });
            expect(sha512Driver.needsRehash(stored)).toBe(true);
        });

        test("returns true when stored uses a smaller keyLength than current", async () => {
            const weak = makeDriver({ keyLength: 16 });
            const stored = await weak.make(Buffer.from("test", "utf8"));
            const strong = makeDriver({ keyLength: 32 });
            expect(strong.needsRehash(stored)).toBe(true);
        });

        test("returns true on unparseable input", () => {
            expect(makeDriver().needsRehash("not-a-hash")).toBe(true);
        });

        test("returns true on algorithm mismatch", () => {
            const bcryptHash = "$2b$04$abcdefghijklmnopqrstuv1234567890123456789012345678901";
            expect(makeDriver().needsRehash(bcryptHash)).toBe(true);
        });
    });

    describe("inspect", () => {
        test("returns the parsed pbkdf2 parameters for a real driver-produced hash — including keyLength recovered from the hash byte length", async () => {
            // Like scrypt, PBKDF2's PHC format does NOT serialise
            // `keyLength` explicitly — it's recovered at parse time
            // from `hashBuffer.length`. Asserting the recovered value
            // pins the roundtrip against a regression where the
            // parser silently truncates or pads bytes during base64
            // decoding.
            const driver = makeDriver({ iterations: 1000, keyLength: 32, digest: "sha384" });
            const stored = await driver.make(Buffer.from("test", "utf8"));
            const result = driver.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Pbkdf2) throw new Error("type guard failed");
            expect(result.value.iterations).toBe(1000);
            expect(result.value.digest).toBe("sha384");
            expect(result.value.keyLength).toBe(32);
        });

        test("inspect recovers a non-default keyLength accurately — guards against a hardcoded 32 in the parse path", async () => {
            // Defence-in-depth (mirror of the scrypt driver's
            // matching test): a recovered `keyLength` that always
            // reads as the framework default would silently pass the
            // happy-path test above. Force a different value to pin
            // that the parser tracks the actual byte length.
            const driver = makeDriver({ keyLength: 64 });
            const stored = await driver.make(Buffer.from("test", "utf8"));
            const result = driver.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Pbkdf2) throw new Error("type guard failed");
            expect(result.value.keyLength).toBe(64);
        });
    });
});
