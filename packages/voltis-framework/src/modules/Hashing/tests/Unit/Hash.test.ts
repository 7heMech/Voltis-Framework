import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Argon2idDriver } from "@voltis/modules/Hashing/Drivers/Argon2idDriver";
import { BcryptDriver } from "@voltis/modules/Hashing/Drivers/BcryptDriver";
import type { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { Pbkdf2Driver } from "@voltis/modules/Hashing/Drivers/Pbkdf2Driver";
import { ScryptDriver } from "@voltis/modules/Hashing/Drivers/ScryptDriver";
import { InvalidHashOptionError } from "@voltis/modules/Hashing/Errors/InvalidHashOptionError";
import { Hash } from "@voltis/modules/Hashing/Hash";
import { HashManager } from "@voltis/modules/Hashing/HashManager";
import { hash } from "@voltis/modules/Hashing/Helpers/hash";
import { resetGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import type { HashingConfigShape } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { PasswordHashOptions } from "@voltis/modules/Hashing/Types/PasswordHashOptions";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The `Hash` facade and the `hash()` helper, the two ways application
 * code reaches the bound `HashManager` without the container. Both must
 * hand every call to the one bound manager, its options included, so a
 * password hashed through one is checked the same way through the other,
 * and a call that asks for the exact text gets it whichever way it came.
 */

/** `é` as one code point, and as `e` with a combining accent: one password, typed on two keyboards. */
const COMPOSED_PASSWORD = "caf\u00E9-secret";
const DECOMPOSED_PASSWORD = "cafe\u0301-secret";

function makeManager(config?: Partial<HashingConfigShape>): HashManager
{
    const resolved: HashingConfigShape = {
        default: HashAlgorithm.Argon2id,
        pepper: "",
        argon2id: { memoryCost: 8192, timeCost: 1 },
        bcrypt: { rounds: 4 },
        scrypt: { cost: 1024, blockSize: 8, parallelisation: 1, keyLength: 32 },
        pbkdf2: { iterations: 1000, keyLength: 32, digest: "sha256" },
        legacyWarnings: false,
        ...config,
    };
    const drivers: Readonly<Record<HashAlgorithm, HashDriver>> = {
        [HashAlgorithm.Argon2id]: new Argon2idDriver(resolved.argon2id),
        [HashAlgorithm.Bcrypt]:   new BcryptDriver(resolved.bcrypt),
        [HashAlgorithm.Scrypt]:   new ScryptDriver(resolved.scrypt),
        [HashAlgorithm.Pbkdf2]:   new Pbkdf2Driver(resolved.pbkdf2),
    };
    return new HashManager(resolved, drivers);
}

describe("Hash (static facade)", () => {
    beforeEach(() =>
    {
        // The facade reads through the global accessor — bind a
        // fresh manager per test so state can't bleed between cases.
        Hash.bind(makeManager());
    });

    afterEach(() =>
    {
        resetGlobalHashManager();
    });

    describe("bind + current — the lifecycle hooks tests use", () => {
        test("current() returns the bound manager (identity, not a copy)", () => {
            const manager = makeManager();
            Hash.bind(manager);
            expect(Hash.current()).toBe(manager);
        });

        test("bind replaces an existing manager — re-binding is observable on the next read", () => {
            const first = makeManager();
            const second = makeManager();
            Hash.bind(first);
            Hash.bind(second);
            expect(Hash.current()).toBe(second);
        });
    });

    describe("delegation — every method proxies to the bound manager", () => {
        test("make round-trips through verify", async () => {
            const stored = await Hash.make("hunter2");
            await expect(Hash.verify("hunter2", stored)).resolves.toBe(true);
        });

        test("verify rejects a different plaintext", async () => {
            const stored = await Hash.make("hunter2");
            await expect(Hash.verify("hunter3", stored)).resolves.toBe(false);
        });

        test("needsRehash returns false for a freshly-made hash under matching parameters", async () => {
            const stored = await Hash.make("hunter2");
            expect(Hash.needsRehash(stored)).toBe(false);
        });

        test("inspect returns Result.ok with the algorithm tag for a freshly-made hash", async () => {
            const stored = await Hash.make("hunter2");
            const result = Hash.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            expect(result.value.algorithm).toBe(HashAlgorithm.Argon2id);
        });

        test("inspect returns Result.error for garbage input — never throws", () => {
            const result = Hash.inspect("not-a-hash");
            expect(result.ok).toBe(false);
        });

        test("driver(name) returns the matching driver instance", () => {
            expect(Hash.driver(HashAlgorithm.Bcrypt)).toBeInstanceOf(BcryptDriver);
            expect(Hash.driver(HashAlgorithm.Argon2id)).toBeInstanceOf(Argon2idDriver);
        });
    });

    describe("the normalise option, passed through to the bound manager", () => {
        test("Hash.verify() takes one password typed in another Unicode form, and with normalise false checks the exact text", async () => {
            const stored = await Hash.make(COMPOSED_PASSWORD);

            await expect(Hash.verify(DECOMPOSED_PASSWORD, stored)).resolves.toBe(true);
            await expect(Hash.verify(DECOMPOSED_PASSWORD, stored, { normalise: false })).resolves.toBe(false);
        });

        test("Hash.make() with normalise false hashes the exact text, which a normalising check of another form refuses", async () => {
            const stored = await Hash.make(DECOMPOSED_PASSWORD, { normalise: false });

            await expect(Hash.verify(COMPOSED_PASSWORD, stored)).resolves.toBe(false);
            await expect(Hash.verify(DECOMPOSED_PASSWORD, stored, { normalise: false })).resolves.toBe(true);
        });

        test("with the setting off, Hash.verify() given normalise true accepts a hash a normalising app made", async () => {
            const stored = await makeManager().make(COMPOSED_PASSWORD);

            Hash.bind(makeManager({ normalisePasswords: false }));

            await expect(Hash.verify(DECOMPOSED_PASSWORD, stored)).resolves.toBe(false);
            await expect(Hash.verify(DECOMPOSED_PASSWORD, stored, { normalise: true })).resolves.toBe(true);
        });

        test("hash().make() and hash().verify() pass the option on as the facade does", async () => {
            const stored = await hash().make(DECOMPOSED_PASSWORD, { normalise: false });

            await expect(hash().verify(COMPOSED_PASSWORD, stored)).resolves.toBe(false);
            await expect(hash().verify(DECOMPOSED_PASSWORD, stored, { normalise: false })).resolves.toBe(true);
        });

        test("an option that is not true or false is refused through the facade with InvalidHashOptionError", async () => {
            const notTrueOrFalse = { normalise: 1 } as unknown as PasswordHashOptions;
            const refusal = await FailureCapture.rejection(async () => await Hash.verify("hunter2", await Hash.make("hunter2"), notTrueOrFalse), InvalidHashOptionError);

            expect(refusal.optionName).toBe("normalise");
        });
    });

    describe("hash() helper — function-style accessor", () => {
        test("returns the same HashManager that Hash.current() returns", () => {
            // The helper is sugar for the facade — both surfaces
            // must agree on the bound instance or callers will see
            // inconsistent state.
            expect(hash()).toBe(Hash.current());
        });
    });

    describe("safety against an unbound facade", () => {
        test("any method called before bind() throws a clear error pointing at boot", () => {
            // Confirm the failure mode the global accessor enforces.
            // The user sees the message and reaches for boot order,
            // not for whatever happened to crash inside Hash.make.
            resetGlobalHashManager();
            expect(() => Hash.current()).toThrow(/before the Hashing module finished its boot/);
        });
    });
});
