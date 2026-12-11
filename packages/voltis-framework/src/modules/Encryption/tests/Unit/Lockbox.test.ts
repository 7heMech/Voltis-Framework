import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { BoundLockbox } from "#voltis/modules/Encryption/BoundLockbox";
import type { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { resetGlobalEncryptionManager } from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "#voltis/modules/Encryption/Lockbox";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

describe("Lockbox (static facade — delegation to bound manager)", () =>
{
    let manager: EncryptionManager;

    beforeEach(() =>
    {
        manager = makeEncryptionManager();
        Lockbox.bind(manager);
    });

    afterEach(() =>
    {
        resetGlobalEncryptionManager();
    });

    describe("bind / current — lifecycle hooks tests use", () =>
    {
        test("current() returns the bound manager by identity (not a copy)", () =>
        {
            expect(Lockbox.current()).toBe(manager);
        });

        test("bind replaces the previously-bound manager — re-binding is observable on the next read", () =>
        {
            const replacement = makeEncryptionManager();
            Lockbox.bind(replacement);
            expect(Lockbox.current()).toBe(replacement);
            expect(Lockbox.current()).not.toBe(manager);
        });
    });

    describe("displayName — minification-safe identification", () =>
    {
        test("static displayName property is set on the facade itself", () =>
        {
            expect(Lockbox.displayName).toBe("Lockbox");
        });
    });

    describe("encrypt / decrypt delegation", () =>
    {
        test("encrypt round-trips through decrypt against the bound manager", async () =>
        {
            const token = await Lockbox.encrypt("via-facade");
            await expect(Lockbox.decrypt(token)).resolves.toBe("via-facade");
        });

        test("encryptJson + decryptJson delegate correctly", async () =>
        {
            const obj = { facade: "test", n: 7 };
            const token = await Lockbox.encryptJson(obj);
            const back = await Lockbox.decryptJson<typeof obj>(token);
            expect(back).toEqual(obj);
        });

        test("encryptBuffer + decryptBuffer delegate correctly", async () =>
        {
            const binary = Buffer.from([0x42, 0x99, 0xff]);
            const envelope = await Lockbox.encryptBuffer(binary);
            const back = await Lockbox.decryptBuffer(envelope);
            expect(back.equals(binary)).toBe(true);
        });

        test("tryDecrypt routes both ok and error arms through the bound manager", async () =>
        {
            const token = await Lockbox.encrypt("ok-payload");

            const ok = await Lockbox.tryDecrypt(token);
            expect(ok.ok).toBe(true);

            const bad = await Lockbox.tryDecrypt("garbage");
            expect(bad.ok).toBe(false);
        });
    });

    describe("driver / forPurpose — chainable BoundLockbox factories", () =>
    {
        test("Lockbox.driver(name) returns a BoundLockbox routed through the bound manager", async () =>
        {
            const bound = Lockbox.driver(EncryptionAlgorithm.Aes256Cbc);
            expect(bound).toBeInstanceOf(BoundLockbox);

            const token = await bound.encrypt("via-cbc");
            await expect(Lockbox.decrypt(token)).resolves.toBe("via-cbc");
        });

        test("Lockbox.forPurpose(purpose) returns a BoundLockbox routed through the bound manager", async () =>
        {
            const bound = Lockbox.forPurpose("test-purpose");
            expect(bound).toBeInstanceOf(BoundLockbox);

            const token = await bound.encrypt("scoped");
            await expect(Lockbox.forPurpose("test-purpose").decrypt(token)).resolves.toBe("scoped");
        });
    });

    describe("diagnostic delegation", () =>
    {
        test("usesCurrentKey delegates to the bound manager", async () =>
        {
            const token = await Lockbox.encrypt("fresh");
            expect(Lockbox.usesCurrentKey(token)).toBe(true);
        });

        test("inspect delegates to the bound manager", async () =>
        {
            const token = await Lockbox.encrypt("for-inspection");
            const result = Lockbox.inspect(token);
            expect(result.ok).toBe(true);
        });
    });

    describe("re-binding under test — the binding switch is observable per call", () =>
    {
        test("after Lockbox.bind(secondaryManager), facade calls use the secondary's bound state", async () =>
        {
            const secondary = makeEncryptionManager();
            Lockbox.bind(secondary);
            // Encrypted under `secondary`; current() must return it.
            const token = await Lockbox.encrypt("rebound");
            expect(Lockbox.current()).toBe(secondary);
            await expect(Lockbox.decrypt(token)).resolves.toBe("rebound");
        });
    });
});
