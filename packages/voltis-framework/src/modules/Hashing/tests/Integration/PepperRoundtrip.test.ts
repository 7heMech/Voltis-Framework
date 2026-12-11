import { describe, expect, test } from "bun:test";

import { Argon2idDriver } from "#voltis/modules/Hashing/Drivers/Argon2idDriver";
import { BcryptDriver } from "#voltis/modules/Hashing/Drivers/BcryptDriver";
import type { HashDriver } from "#voltis/modules/Hashing/Drivers/HashDriver";
import { Pbkdf2Driver } from "#voltis/modules/Hashing/Drivers/Pbkdf2Driver";
import { ScryptDriver } from "#voltis/modules/Hashing/Drivers/ScryptDriver";
import { HashManager } from "#voltis/modules/Hashing/HashManager";
import type { HashingConfigShape } from "#voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";

function buildManager(overrides: Partial<HashingConfigShape> = {}): HashManager
{
    const config: HashingConfigShape = {
        default: HashAlgorithm.Argon2id,
        pepper: "",
        argon2id: { memoryCost: 8192, timeCost: 1 },
        bcrypt: { rounds: 4 },
        scrypt: { cost: 1024, blockSize: 8, parallelisation: 1, keyLength: 32 },
        pbkdf2: { iterations: 1000, keyLength: 32, digest: "sha256" },
        legacyWarnings: false,
        ...overrides,
    };
    const drivers: Readonly<Record<HashAlgorithm, HashDriver>> = {
        [HashAlgorithm.Argon2id]: new Argon2idDriver(config.argon2id),
        [HashAlgorithm.Bcrypt]:   new BcryptDriver(config.bcrypt),
        [HashAlgorithm.Scrypt]:   new ScryptDriver(config.scrypt),
        [HashAlgorithm.Pbkdf2]:   new Pbkdf2Driver(config.pbkdf2),
    };
    return new HashManager(config, drivers);
}

describe("Pepper roundtrip (integration)", () => {
    describe("the make → verify contract holds for every driver while a pepper is configured", () => {
        // The pepper applies at the manager boundary regardless of
        // which driver downstream handles the password. This loop
        // proves that property end-to-end for all four drivers in
        // one go.
        const algorithms: HashAlgorithm[] = [
            HashAlgorithm.Argon2id,
            HashAlgorithm.Bcrypt,
            HashAlgorithm.Scrypt,
            HashAlgorithm.Pbkdf2,
        ];
        for (const algorithm of algorithms)
        {
            test(`a ${algorithm} hash made under a pepper verifies under the same pepper`, async () => {
                const manager = buildManager({
                    default: algorithm,
                    pepper: "a-real-application-pepper-value",
                });
                const stored = await manager.make("hunter2");
                await expect(manager.verify("hunter2", stored)).resolves.toBe(true);
            });
        }
    });

    describe("pepper rotation deliberately invalidates every existing hash", () => {
        // This is the cost-of-defence property — rotating the pepper
        // is a destructive operation by design, because the pepper's
        // whole purpose is to remain unknown to an attacker who has
        // compromised the DB. A rotation is a "force all users to
        // reset password" event.
        test("a hash produced under pepper A does not verify under pepper B", async () => {
            const pepperA = buildManager({ pepper: "first-pepper-value" });
            const pepperB = buildManager({ pepper: "second-pepper-value" });

            const stored = await pepperA.make("hunter2");

            await expect(pepperA.verify("hunter2", stored)).resolves.toBe(true);
            await expect(pepperB.verify("hunter2", stored)).resolves.toBe(false);
        });

        test("the rotation property holds for the bcrypt driver too — peppers run through HMAC before the 72-byte boundary", async () => {
            // Bcrypt notoriously truncates passwords at 72 bytes,
            // which is a hazard the HMAC pepper specifically fixes
            // (the 64-byte HMAC-SHA512 output is always under the limit).
            // Confirm the rotation property still holds for bcrypt.
            const pepperA = buildManager({ default: HashAlgorithm.Bcrypt, pepper: "first" });
            const pepperB = buildManager({ default: HashAlgorithm.Bcrypt, pepper: "second" });
            const stored = await pepperA.make("hunter2");
            await expect(pepperB.verify("hunter2", stored)).resolves.toBe(false);
        });
    });

    describe("pepper-aware semantics across very-long passwords", () => {
        test("a long password is hashed at the HMAC boundary regardless of driver — bcrypt's 72-byte truncation is sidestepped", async () => {
            // A password longer than 72 bytes would normally collide
            // with another password sharing the first 72 bytes under
            // raw bcrypt. With the pepper HMAC applied first, the
            // driver only ever sees a 64-byte input, so the collision
            // disappears.
            const manager = buildManager({
                default: HashAlgorithm.Bcrypt,
                pepper: "active-pepper",
            });
            const longA = "x".repeat(100) + "-a-suffix";
            const longB = "x".repeat(100) + "-different-suffix";

            const storedA = await manager.make(longA);
            await expect(manager.verify(longA, storedA)).resolves.toBe(true);
            // The two passwords share the first 100 chars but differ
            // afterward. Under raw bcrypt this would still verify
            // because both get truncated to "xxxxxxxx..."; the HMAC
            // pepper breaks that collision.
            await expect(manager.verify(longB, storedA)).resolves.toBe(false);
        });
    });
});
