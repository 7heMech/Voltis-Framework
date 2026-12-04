import { describe, expect, test } from "bun:test";
import { CountingHashManager } from "@voltis/modules/Testing/Internal/Hashing/CountingHashManager";
import { HashManager } from "@voltis/modules/Hashing/HashManager";

/**
 * The hash manager the Auth suites hand the module, so a case can pin
 * how much hashing a call did. It must hash and verify exactly as the
 * real manager does, or a count it reports would be of different work.
 */
describe("CountingHashManager", () =>
{
    test("counts each hash made and each password verified, and resetCounts() starts both again", async () =>
    {
        const hashes = CountingHashManager.create();
        const storedHash = await hashes.make("correct horse");

        await hashes.verify("correct horse", storedHash);
        await hashes.verify("wrong horse", storedHash);

        expect([hashes.hashCount, hashes.verificationCount]).toEqual([1, 2]);

        hashes.resetCounts();

        expect([hashes.hashCount, hashes.verificationCount]).toEqual([0, 0]);
    });

    test("is a real hash manager: its hash verifies under the plain one, and a wrong password is refused", async () =>
    {
        const hashes = CountingHashManager.create();
        const storedHash = await hashes.make("correct horse");

        expect(hashes).toBeInstanceOf(HashManager);
        expect(await hashes.verify("correct horse", storedHash)).toBe(true);
        expect(await hashes.verify("wrong horse", storedHash)).toBe(false);
        expect(storedHash.startsWith("$argon2id$")).toBe(true);
    });

    test("counts a verification of a malformed stored hash too, which answers false as the real manager does", async () =>
    {
        const hashes = CountingHashManager.create();

        expect(await hashes.verify("anything", "not a hash")).toBe(false);
        expect(hashes.verificationCount).toBe(1);
    });
});
