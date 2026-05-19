import { describe, expect, test } from "bun:test";

import { ScryptDriver } from "@voltis/modules/Hashing/Drivers/ScryptDriver";
import type { ScryptConfig } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";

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

        test("returns true when stored uses a lower cost", async () => {
            const weak = makeDriver({ cost: 1024 });
            const stored = await weak.make(Buffer.from("test", "utf8"));
            const strong = makeDriver({ cost: 2048 });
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
        test("returns the parsed scrypt parameters for a real driver-produced hash", async () => {
            const driver = makeDriver({ cost: 1024, blockSize: 8, parallelisation: 1 });
            const stored = await driver.make(Buffer.from("test", "utf8"));
            const result = driver.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Scrypt) throw new Error("type guard failed");
            expect(result.value.cost).toBe(1024);
            expect(result.value.blockSize).toBe(8);
            expect(result.value.parallelisation).toBe(1);
        });
    });
});
