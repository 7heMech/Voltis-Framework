import { describe, expect, test } from "bun:test";

import { ScryptDriver } from "#voltis/modules/Hashing/Drivers/ScryptDriver";
import type { ScryptConfig } from "#voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";

function makeDriver(overrides: Partial<ScryptConfig> = {}): ScryptDriver
{
    // Small parameters: N=1024, r=8, p=1 produces ~1MB working
    // memory per hash — fast enough not to slow the suite.
    return new ScryptDriver({
        cost: 1024,
        blockSize: 8,
        parallelisation: 1,
        keyLength: 32,
        ...overrides,
    });
}

describe("ScryptDriver", () => {
    describe("algorithm identity", () => {
        test("advertises the Scrypt token", () => {
            expect(makeDriver().algorithm).toBe(HashAlgorithm.Scrypt);
        });
    });

    describe("make → verify roundtrip", () => {
        test("make produces a $scrypt$ PHC string with the configured log2(N) parameters", async () => {
            // Cost 1024 = 2^10, so the serialiser writes ln=10.
            const driver = makeDriver({ cost: 1024 });
            const stored = await driver.make(Buffer.from("hunter2", "utf8"));
            expect(stored).toMatch(/^\$scrypt\$ln=10,r=8,p=1\$/);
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
            await expect(driver.verify(Buffer.from("test", "utf8"), "$scrypt$bad")).resolves.toBe(false);
        });

        test("verify returns false when the stored hash is for a different algorithm — this driver only handles scrypt", async () => {
            const driver = makeDriver();
            const bcryptHash = "$2b$04$abcdefghijklmnopqrstuv1234567890123456789012345678901";
            await expect(driver.verify(Buffer.from("test", "utf8"), bcryptHash)).resolves.toBe(false);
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

        test("returns true when stored uses a lower cost (`N`) than current — primary memory-hardness lever", async () => {
            const weak = makeDriver({ cost: 1024 });
            const stored = await weak.make(Buffer.from("test", "utf8"));
            const strong = makeDriver({ cost: 2048 });
            expect(strong.needsRehash(stored)).toBe(true);
        });

        test("returns true when stored uses a smaller blockSize (`r`) than current — secondary memory-hardness lever, must trigger rehash", async () => {
            // scrypt's working memory is `128 * N * r * p` bytes — `r`
            // is an independent security parameter, so a stored hash with
            // `r=8` against a current driver configured at `r=16` must
            // be flagged for upgrade. Pre-fix, this branch of
            // `ScryptDriver.needsRehash` was entirely uncovered.
            const weak = makeDriver({ blockSize: 8 });
            const stored = await weak.make(Buffer.from("test", "utf8"));
            const strong = makeDriver({ blockSize: 16 });
            expect(strong.needsRehash(stored)).toBe(true);
        });

        test("returns true when stored uses a smaller parallelisation (`p`) than current — third memory-hardness lever, must trigger rehash", async () => {
            // scrypt's `p` parameter multiplies CPU work alongside
            // `cost` and `blockSize`. Upgrading from `p=1` to `p=2`
            // is a real configuration change that should trigger a
            // rehash on next login. Pre-fix, this branch was
            // uncovered alongside `blockSize`.
            const weak = makeDriver({ parallelisation: 1 });
            const stored = await weak.make(Buffer.from("test", "utf8"));
            const strong = makeDriver({ parallelisation: 2 });
            expect(strong.needsRehash(stored)).toBe(true);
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
        test("returns the parsed scrypt parameters for a real driver-produced hash — including keyLength recovered from the hash byte length", async () => {
            // Scrypt's PHC format does NOT serialise `keyLength`
            // explicitly — it's recovered at parse time from
            // `hashBuffer.length`. That roundtrip was previously
            // exercised but not directly asserted, so a regression
            // where the parser silently lost the length (e.g. by
            // stripping bytes during base64 decode) would have shipped
            // green. Pinning the value here closes that gap.
            const driver = makeDriver({ cost: 1024, blockSize: 8, parallelisation: 1, keyLength: 32 });
            const stored = await driver.make(Buffer.from("test", "utf8"));
            const result = driver.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Scrypt) throw new Error("type guard failed");
            expect(result.value.cost).toBe(1024);
            expect(result.value.blockSize).toBe(8);
            expect(result.value.parallelisation).toBe(1);
            expect(result.value.keyLength).toBe(32);
        });

        test("inspect recovers a non-default keyLength accurately — guards against a hardcoded 32 in the parse path", async () => {
            // Defence-in-depth: confirm the recovered `keyLength`
            // tracks the driver's actual setting rather than a
            // hardcoded constant baked into the parser. Using
            // `keyLength: 64` (the framework default in the userland
            // config template) makes a parser regression that pinned
            // the value at 32 immediately fail this test.
            const driver = makeDriver({ keyLength: 64 });
            const stored = await driver.make(Buffer.from("test", "utf8"));
            const result = driver.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Scrypt) throw new Error("type guard failed");
            expect(result.value.keyLength).toBe(64);
        });
    });
});
