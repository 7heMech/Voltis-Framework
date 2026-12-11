import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { BoundLockbox } from "#voltis/modules/Encryption/BoundLockbox";
import type { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { TamperedPayloadError } from "#voltis/modules/Encryption/Errors/TamperedPayloadError";
import { resetGlobalEncryptionManager } from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "#voltis/modules/Encryption/Lockbox";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

describe("BoundLockbox (closure-bound chainable proxy)", () =>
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

    describe("encapsulation — no manager reference visible on the instance", () =>
    {
        test("own enumerable properties are exactly algorithm, purpose, closures — no `manager` field leaks", () =>
        {
            const bound = manager.forPurpose("p");
            const ownKeys = Object.keys(bound).sort();
            expect(ownKeys).toEqual(["algorithm", "closures", "purpose"]);
        });
    });

    describe("operations delegate through the closures struct", () =>
    {
        test("encrypt delegates to the closure-bound encrypt function", async () =>
        {
            const token = await manager.forPurpose("e").encrypt("payload");
            await expect(manager.forPurpose("e").decrypt(token)).resolves.toBe("payload");
        });

        test("encryptJson wraps JSON.stringify around the encrypt closure", async () =>
        {
            const obj = { x: 1, y: "two" };
            const token = await manager.forPurpose("j").encryptJson(obj);
            const back = await manager.forPurpose("j").decryptJson<typeof obj>(token);
            expect(back).toEqual(obj);
        });

        test("encryptBuffer delegates to the closure-bound encryptBuffer function", async () =>
        {
            const binary = Buffer.from([0x01, 0x02, 0x03]);
            const envelope = await manager.forPurpose("b").encryptBuffer(binary);
            const back = await manager.forPurpose("b").decryptBuffer(envelope);
            expect(back.equals(binary)).toBe(true);
        });

        test("decryptJson wraps JSON.parse around the decrypt closure", async () =>
        {
            const obj = { y: 42 };
            const token = await manager.forPurpose("dj").encryptJson(obj);
            const back = await manager.forPurpose("dj").decryptJson<typeof obj>(token);
            expect(back).toEqual(obj);
        });

        test("tryDecrypt delegates to the closure-bound tryDecrypt function", async () =>
        {
            const token = await manager.forPurpose("td").encrypt("ok");

            const ok = await manager.forPurpose("td").tryDecrypt(token);
            expect(ok.ok).toBe(true);

            const wrong = await manager.forPurpose("wrong").tryDecrypt(token);
            expect(wrong.ok).toBe(false);
            if (wrong.ok === false)
            {
                expect(wrong.error).toBeInstanceOf(TamperedPayloadError);
            }
        });
    });

    describe("chainable selectors — immutable rebinding via closures.rebind", () =>
    {
        test("driver(name) returns a NEW BoundLockbox carrying the new algorithm and the original purpose", async () =>
        {
            const original = manager.forPurpose("chain");
            const rebound = original.driver(EncryptionAlgorithm.Aes128Gcm);

            expect(rebound).not.toBe(original);
            expect(rebound).toBeInstanceOf(BoundLockbox);

            // Round-trip via the rebound chain.
            const token = await rebound.encrypt("payload");
            await expect(manager.forPurpose("chain").decrypt(token)).resolves.toBe("payload");
        });

        test("forPurpose(purpose) returns a NEW BoundLockbox carrying the original algorithm and the new purpose", async () =>
        {
            const original = manager.forDriver(EncryptionAlgorithm.Aes256Cbc);
            const rebound = original.forPurpose("new-purpose");

            expect(rebound).not.toBe(original);
            expect(rebound).toBeInstanceOf(BoundLockbox);

            const token = await rebound.encrypt("payload");
            await expect(manager.forPurpose("new-purpose").decrypt(token)).resolves.toBe("payload");
        });

        test("chaining is immutable — the original BoundLockbox's behavior does not change after rebind", async () =>
        {
            const original = manager.forPurpose("first");
            // Construct a sibling — should not mutate `original`.
            void original.forPurpose("second");

            // The original's encrypt path still uses purpose
            // "first" — the sibling did not bleed into it.
            const token = await original.encrypt("payload");
            await expect(manager.forPurpose("first").decrypt(token)).resolves.toBe("payload");
            await expect(manager.forPurpose("second").decrypt(token)).rejects.toBeInstanceOf(TamperedPayloadError);
        });

        test("the last call in the chain wins (forPurpose then forPurpose overrides the earlier one)", async () =>
        {
            const token = await manager.forPurpose("p1").forPurpose("p2").encrypt("payload");
            await expect(manager.forPurpose("p2").decrypt(token)).resolves.toBe("payload");
            await expect(manager.forPurpose("p1").decrypt(token)).rejects.toBeInstanceOf(TamperedPayloadError);
        });
    });

    describe("displayName — minification-safe identification", () =>
    {
        test("static displayName property is set on the class", () =>
        {
            expect(BoundLockbox.displayName).toBe("BoundLockbox");
        });
    });
});
