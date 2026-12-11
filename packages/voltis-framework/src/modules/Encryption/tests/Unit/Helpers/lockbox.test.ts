import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { lockbox } from "#voltis/modules/Encryption/Helpers/lockbox";
import { resetGlobalEncryptionManager } from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "#voltis/modules/Encryption/Lockbox";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

describe("lockbox() helper", () =>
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

    test("returns the same EncryptionManager instance Lockbox.current() returns (identity, not a copy)", () =>
    {
        expect(lockbox()).toBe(Lockbox.current());
    });

    test("returns the exact manager that was bound — re-binding is observable on the next call", () =>
    {
        expect(lockbox()).toBe(manager);

        const replacement = makeEncryptionManager();
        Lockbox.bind(replacement);

        expect(lockbox()).toBe(replacement);
        expect(lockbox()).not.toBe(manager);
    });

    test("throws when called before a manager is bound — same loud-failure posture as Lockbox.current()", () =>
    {
        resetGlobalEncryptionManager();

        let helperError: unknown = null;
        try { lockbox(); }
        catch (error) { helperError = error; }

        let facadeError: unknown = null;
        try { Lockbox.current(); }
        catch (error) { facadeError = error; }

        // Both paths must surface the same "manager not bound"
        // failure mode — the helper is a thin alias.
        expect(helperError).toBeInstanceOf(Error);
        expect(facadeError).toBeInstanceOf(Error);
        expect((helperError as Error).message).toBe((facadeError as Error).message);
    });

    test("usable inline within an expression — the ergonomic the helper exists for", async () =>
    {
        // The whole reason `lockbox()` exists alongside
        // `Lockbox.current()` is that the function-style accessor
        // composes nicely inside an expression.
        const token = await lockbox().encrypt("via-helper");
        await expect(lockbox().decrypt(token)).resolves.toBe("via-helper");
    });
});
