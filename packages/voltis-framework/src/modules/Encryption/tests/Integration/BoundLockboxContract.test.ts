import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { BoundLockbox } from "@voltis/modules/Encryption/BoundLockbox";
import { EncryptionDriver } from "@voltis/modules/Encryption/Drivers/EncryptionDriver";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

describe("BoundLockbox ↔ EncryptionManager refactor contract", () =>
{
    let manager: EncryptionManager;

    beforeEach(() =>
    {
        manager = makeEncryptionManager();
        // Bind so the `Lockbox` facade resolves against the same manager.
        Lockbox.bind(manager);
    });

    afterEach(() =>
    {
        resetGlobalEncryptionManager();
    });

    describe("encapsulation — BoundLockbox cannot leak the manager", () =>
    {
        test("BoundLockbox instances expose no `manager` own property — only algorithm, purpose, and closures live on the instance", () =>
        {
            // The closure-bound pattern's central guarantee. If
            // someone reintroduces a `manager` field on
            // BoundLockbox, userland holding a BoundLockbox could
            // walk back to the EncryptionManager and call private
            // orchestration paths. This test pins that down.
            const bound = manager.forPurpose("user-bound");
            const ownKeys = Object.keys(bound);

            expect(ownKeys).not.toContain("manager");
            expect(ownKeys.sort()).toEqual(["algorithm", "closures", "purpose"]);
        });

        test("BoundLockbox does not satisfy `instanceof EncryptionManager` — the two are unrelated types", () =>
        {
            const bound = manager.forPurpose("p");
            expect(bound).toBeInstanceOf(BoundLockbox);
            expect(bound as unknown).not.toBeInstanceOf(EncryptionManager);
        });
    });

    describe("encapsulation — EncryptionManager hides flat-positional Scoped methods", () =>
    {
        // The pre-refactor public methods (`encryptScoped`,
        // `decryptScoped`, etc.) are now private (`doEncrypt`,
        // `doDecrypt`, etc.) and reached only via closures. Anyone
        // holding an EncryptionManager reference via DI must NOT
        // be able to call the old names.
        const scopedNames = [
            "encryptScoped",
            "encryptBufferScoped",
            "decryptScoped",
            "decryptBufferScoped",
            "tryDecryptScoped",
        ] as const;

        for (const name of scopedNames)
        {
            test(`'${name}' is not on the EncryptionManager public surface (closure-bound refactor)`, () =>
            {
                const surface = manager as unknown as Record<string, unknown>;
                expect(typeof surface[name]).toBe("undefined");
            });
        }

        test("the public binding entry points (forPurpose / forDriver / driver) are the only chainable surface", () =>
        {
            // forPurpose / forDriver return BoundLockbox; driver
            // returns the raw EncryptionDriver (escape hatch). All
            // three exist and have the documented return shapes.
            expect(manager.forPurpose("x")).toBeInstanceOf(BoundLockbox);
            expect(manager.forDriver(EncryptionAlgorithm.Aes128Gcm)).toBeInstanceOf(BoundLockbox);
            expect(manager.driver(EncryptionAlgorithm.Aes256Gcm)).toBeInstanceOf(EncryptionDriver);
        });
    });

    describe("immutability — chainable calls return new instances", () =>
    {
        test("BoundLockbox.driver(name) returns a NEW instance, not `this`", () =>
        {
            const original = manager.forPurpose("p");
            const rebinded = original.driver(EncryptionAlgorithm.Aes128Gcm);
            expect(rebinded).not.toBe(original);
            expect(rebinded).toBeInstanceOf(BoundLockbox);
        });

        test("BoundLockbox.forPurpose(p) returns a NEW instance, not `this`", () =>
        {
            const original = manager.forDriver(EncryptionAlgorithm.Aes128Gcm);
            const rebinded = original.forPurpose("p");
            expect(rebinded).not.toBe(original);
            expect(rebinded).toBeInstanceOf(BoundLockbox);
        });

        test("original BoundLockbox is unchanged after a chained call (purpose binding survives rebind on a sibling)", async () =>
        {
            // Encrypt with the original AFTER chaining a sibling
            // off it; the original's purpose must still apply.
            // This catches a regression where chaining mutated the
            // shared state rather than producing a new closure.
            const original = manager.forPurpose("first");
            // Construct a sibling and discard the return — the
            // assertion below proves the construction did not
            // mutate `original`. `void` makes the discard
            // intentional under strict-unused rules.
            void original.forPurpose("second");

            const token = await original.encrypt("payload");
            // Decryption under "first" succeeds; under "second"
            // would fail with TamperedPayloadError.
            await expect(manager.forPurpose("first").decrypt(token)).resolves.toBe("payload");
            await expect(manager.forPurpose("second").decrypt(token)).rejects.toBeInstanceOf(TamperedPayloadError);
        });
    });

    describe("rebind — latest binding wins along a chain", () =>
    {
        test("driver(A).driver(B).encrypt(...) uses algorithm B (the latest binding)", async () =>
        {
            // forDriver(Aes128Gcm).driver(Aes256Cbc).encrypt(...)
            // → payload.alg === "aes-256-cbc"
            const token = await manager
                .forDriver(EncryptionAlgorithm.Aes128Gcm)
                .driver(EncryptionAlgorithm.Aes256Cbc)
                .encrypt("rebind-payload");

            const inspect = manager.inspect(token);
            expect(inspect.ok).toBe(true);
            if (inspect.ok === true)
            {
                expect(inspect.value.usedAlgorithm).toBe(EncryptionAlgorithm.Aes256Cbc);
            }
        });

        test("forPurpose(p1).forPurpose(p2).encrypt(...) uses purpose p2 (the latest binding)", async () =>
        {
            const token = await manager
                .forPurpose("first-purpose")
                .forPurpose("second-purpose")
                .encrypt("rebind-purpose-payload");

            const inspect = manager.inspect(token);
            expect(inspect.ok).toBe(true);
            if (inspect.ok === true)
            {
                expect(inspect.value.purpose).toBe("second-purpose");
            }

            // And only "second-purpose" decrypts it.
            await expect(manager.forPurpose("second-purpose").decrypt(token)).resolves.toBe("rebind-purpose-payload");
            await expect(manager.forPurpose("first-purpose").decrypt(token)).rejects.toBeInstanceOf(TamperedPayloadError);
        });
    });

    describe("chain orientation — forward and reverse orders produce equivalent payloads", () =>
    {
        test("driver(A).forPurpose(P).encrypt(v) and forPurpose(P).driver(A).encrypt(v) produce structurally equivalent envelopes", async () =>
        {
            // Both orders must produce envelopes with the SAME
            // algorithm and SAME purpose. Ciphertext bytes differ
            // (random IVs / counter advances), but inspect()
            // metadata must match.
            const forward = await manager
                .forDriver(EncryptionAlgorithm.Aes128Gcm)
                .forPurpose("chain-purpose")
                .encrypt("orientation-payload");

            const reverse = await manager
                .forPurpose("chain-purpose")
                .driver(EncryptionAlgorithm.Aes128Gcm)
                .encrypt("orientation-payload");

            const forwardInfo = manager.inspect(forward);
            const reverseInfo = manager.inspect(reverse);

            expect(forwardInfo.ok).toBe(true);
            expect(reverseInfo.ok).toBe(true);
            if (forwardInfo.ok === true && reverseInfo.ok === true)
            {
                expect(forwardInfo.value.usedAlgorithm).toBe(reverseInfo.value.usedAlgorithm);
                expect(forwardInfo.value.usedAlgorithm).toBe(EncryptionAlgorithm.Aes128Gcm);
                expect(forwardInfo.value.purpose).toBe(reverseInfo.value.purpose);
                expect(forwardInfo.value.purpose).toBe("chain-purpose");
            }

            // Both round-trip via the same decrypt binding.
            await expect(
                manager.forPurpose("chain-purpose").decrypt(forward)
            ).resolves.toBe("orientation-payload");
            await expect(
                manager.forPurpose("chain-purpose").decrypt(reverse)
            ).resolves.toBe("orientation-payload");
        });
    });

    describe("round trips — closure-bound dispatch reaches the right private methods", () =>
    {
        test("manager.forPurpose(p).encrypt → manager.forPurpose(p).decrypt round-trips", async () =>
        {
            const token = await manager.forPurpose("verify").encrypt("hello-bound");
            await expect(manager.forPurpose("verify").decrypt(token)).resolves.toBe("hello-bound");
        });

        test("manager.forDriver(alg).encrypt produces a payload whose envelope reports `alg`", async () =>
        {
            const token = await manager.forDriver(EncryptionAlgorithm.Aes128Gcm).encrypt("driver-bound");
            const inspect = manager.inspect(token);
            expect(inspect.ok).toBe(true);
            if (inspect.ok === true)
            {
                expect(inspect.value.usedAlgorithm).toBe(EncryptionAlgorithm.Aes128Gcm);
            }
            await expect(manager.decrypt(token)).resolves.toBe("driver-bound");
        });

        test("the static Lockbox facade routes through the same manager and BoundLockbox shape", async () =>
        {
            // Lockbox.driver(name) is the public form of
            // manager.forDriver(name). Both produce a
            // BoundLockbox; round trips must compose.
            const token = await Lockbox.driver(EncryptionAlgorithm.Aes128Gcm)
                .forPurpose("facade-purpose")
                .encrypt("facade-payload");

            await expect(
                Lockbox.forPurpose("facade-purpose").decrypt(token)
            ).resolves.toBe("facade-payload");
        });

        test("BoundLockbox.tryDecrypt routes through the closure surface for both ok and error arms", async () =>
        {
            const token = await manager.forPurpose("try-decrypt").encrypt("try-payload");

            const okResult = await manager.forPurpose("try-decrypt").tryDecrypt(token);
            expect(okResult.ok).toBe(true);
            if (okResult.ok === true)
            {
                expect(okResult.value).toBe("try-payload");
            }

            // Wrong purpose binding → TamperedPayloadError via
            // Result, not a throw. Same closure path.
            const errResult = await manager.forPurpose("different-purpose").tryDecrypt(token);
            expect(errResult.ok).toBe(false);
            if (errResult.ok === false)
            {
                expect(errResult.error).toBeInstanceOf(TamperedPayloadError);
            }
        });
    });

    describe("purpose enforcement — symmetric on both sides (regression guard)", () =>
    {
        test("encrypt under purpose, decrypt with no binding → TamperedPayloadError before any cipher work", async () =>
        {
            const token = await manager.forPurpose("strict").encrypt("payload");
            await expect(manager.decrypt(token)).rejects.toBeInstanceOf(TamperedPayloadError);
        });

        test("encrypt with no purpose, decrypt under a purpose binding → TamperedPayloadError", async () =>
        {
            const token = await manager.encrypt("payload");
            await expect(manager.forPurpose("strict").decrypt(token)).rejects.toBeInstanceOf(TamperedPayloadError);
        });

        test("encrypt under purpose A, decrypt under purpose B → TamperedPayloadError", async () =>
        {
            const token = await manager.forPurpose("alpha").encrypt("payload");
            await expect(manager.forPurpose("beta").decrypt(token)).rejects.toBeInstanceOf(TamperedPayloadError);
        });
    });
});
