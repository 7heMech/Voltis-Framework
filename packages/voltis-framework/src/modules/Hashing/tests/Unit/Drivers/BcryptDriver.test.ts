import { describe, expect, test } from "bun:test";

import { BcryptDriver } from "#voltis/modules/Hashing/Drivers/BcryptDriver";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";

function makeDriver(rounds = 4): BcryptDriver
{
    // Cost 4 is the lowest legal bcrypt cost and keeps test hashes
    // under ~5ms each. Production should be 10+.
    return new BcryptDriver({ rounds });
}

describe("BcryptDriver", () => {
    describe("algorithm identity", () => {
        test("advertises the Bcrypt token", () => {
            expect(makeDriver().algorithm).toBe(HashAlgorithm.Bcrypt);
        });
    });

    describe("make → verify roundtrip", () => {
        test("make produces a $2b$ PHC string at the configured cost", async () => {
            const driver = makeDriver(4);
            const stored = await driver.make(Buffer.from("hunter2", "utf8"));
            expect(stored).toMatch(/^\$2b\$04\$/);
        });

        test("verify accepts the same plaintext", async () => {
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

        test("verify returns false rather than throwing for corrupted input", async () => {
            const driver = makeDriver();
            await expect(driver.verify(Buffer.from("hunter2", "utf8"), "$2b$notreallyahash")).resolves.toBe(false);
        });

        test("verify returns false for an Argon2id hash of the same plaintext — algorithm-mismatch self-guard", async () => {
            // Symmetric mirror of the Argon2id driver's
            // algorithm-confusion guard. `Bun.password.verify`
            // auto-detects the algorithm from the PHC prefix, so
            // without a driver-level check, `bcryptDriver.verify(input,
            // argon2idHash)` would return `true` whenever the
            // Argon2id hash matches — violating the documented
            // `HashDriver.verify` contract that requires
            // algorithm-tag mismatches to collapse to `false`. The
            // bare driver is publicly reachable via
            // `Hash.driver(HashAlgorithm.Bcrypt).verify`, so the
            // guard has to live here rather than depending on
            // `HashManager.verify`'s pre-routing.
            const plaintext = Buffer.from("hunter2", "utf8");
            const argon2idHash = await Bun.password.hash(plaintext, {
                algorithm: "argon2id",
                memoryCost: 8192,
                timeCost: 1,
            });
            const bcryptDriver = makeDriver();
            await expect(bcryptDriver.verify(plaintext, argon2idHash)).resolves.toBe(false);
        });

        test("successive make() calls salt freshly — same input, different output", async () => {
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
        test("returns false for a stored hash at the same cost as the current driver", async () => {
            const driver = makeDriver(4);
            const stored = await driver.make(Buffer.from("test", "utf8"));
            expect(driver.needsRehash(stored)).toBe(false);
        });

        test("returns true when the stored hash uses a lower cost than the current driver", async () => {
            const weakDriver = makeDriver(4);
            const stored = await weakDriver.make(Buffer.from("test", "utf8"));

            const strongDriver = makeDriver(6);
            expect(strongDriver.needsRehash(stored)).toBe(true);
        });

        test("returns true for legacy $2a$ hashes regardless of cost — they predate the wraparound fix", () => {
            // $2a$ pre-dates bcrypt 1.0.4 / the OpenBSD wraparound
            // correction. The bcrypt driver always emits $2b$, so a
            // stored $2a$ should be upgraded on next login even if
            // its cost matches.
            const oldHash = "$2a$04$abcdefghijklmnopqrstuv1234567890123456789012345678901";
            const driver = makeDriver(4);
            expect(driver.needsRehash(oldHash)).toBe(true);
        });

        test("returns true for $2y$ hashes (PHP-flavoured fix, equivalent at verify but not what we emit)", () => {
            const phpHash = "$2y$04$abcdefghijklmnopqrstuv1234567890123456789012345678901";
            const driver = makeDriver(4);
            expect(driver.needsRehash(phpHash)).toBe(true);
        });

        test("returns true for unparseable input — defensive default", () => {
            const driver = makeDriver();
            expect(driver.needsRehash("definitely-not-bcrypt")).toBe(true);
        });

        test("returns true for an Argon2id hash — algorithm mismatch", async () => {
            // From the bcrypt driver's perspective, anything not
            // bcrypt is foreign and needs to be re-emitted.
            const driver = makeDriver();
            const fakeArgon2id = "$argon2id$v=19$m=8192,t=1,p=1$c2FsdHNhbHQ$aGFzaGhhc2g";
            expect(driver.needsRehash(fakeArgon2id)).toBe(true);
        });
    });

    describe("inspect", () => {
        test("returns the bcrypt version and cost for a real bcrypt hash", async () => {
            const driver = makeDriver(4);
            const stored = await driver.make(Buffer.from("test", "utf8"));
            const result = driver.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Bcrypt) throw new Error("type guard failed");
            expect(result.value.version).toBe("2b");
            expect(result.value.cost).toBe(4);
        });
    });

    describe("cost getter — exposed for diagnostics + future audit paths", () => {
        test("returns the rounds value from config", () => {
            expect(makeDriver(7).cost).toBe(7);
        });
    });
});
