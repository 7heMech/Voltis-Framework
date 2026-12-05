import { describe, expect, test } from "bun:test";

import { Argon2idDriver } from "@voltis/modules/Hashing/Drivers/Argon2idDriver";
import { BcryptDriver } from "@voltis/modules/Hashing/Drivers/BcryptDriver";
import type { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { Pbkdf2Driver } from "@voltis/modules/Hashing/Drivers/Pbkdf2Driver";
import { ScryptDriver } from "@voltis/modules/Hashing/Drivers/ScryptDriver";
import { HashingConfigInvalidError } from "@voltis/modules/Hashing/Errors/HashingConfigInvalidError";
import { InvalidHashOptionError } from "@voltis/modules/Hashing/Errors/InvalidHashOptionError";
import { MalformedPlaintextError } from "@voltis/modules/Hashing/Errors/MalformedPlaintextError";
import { UnsupportedAlgorithmError } from "@voltis/modules/Hashing/Errors/UnsupportedAlgorithmError";
import { HashManager } from "@voltis/modules/Hashing/HashManager";
import type { HashingConfigShape } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { PasswordHashOptions } from "@voltis/modules/Hashing/Types/PasswordHashOptions";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

/**
 * `HashManager`, the engine behind `Hash`, `hash()` and an injected
 * manager: it dispatches to a driver by name or by a stored hash's
 * prefix, normalises a password to Unicode NFKC unless the setting or
 * the call says otherwise, applies the pepper, reports a hash made with
 * older settings, and calibrates Argon2id. Hashing and checking make the
 * same choice about normalisation, so a password set in one Unicode form
 * signs in when typed in another, and only a call that asks for the
 * exact text checks the exact text. Text that is not well-formed is
 * refused by `make()` and never matches in `verify()`, since encoded it
 * would read as other text.
 */

// `calibrate()` runs a real Argon2id benchmark loop — see
// SlowTestGate.ts for the rationale on gating these.
const slowTest = test.skipIf(slowTestsEnabled() === false);

function makeConfig(overrides: Partial<HashingConfigShape> = {}): HashingConfigShape
{
    return {
        default: HashAlgorithm.Argon2id,
        pepper: "",
        argon2id: { memoryCost: 8192, timeCost: 1 },
        bcrypt: { rounds: 4 },
        scrypt: { cost: 1024, blockSize: 8, parallelisation: 1, keyLength: 32 },
        pbkdf2: { iterations: 1000, keyLength: 32, digest: "sha256" },
        legacyWarnings: false,
        ...overrides,
    };
}

/** `café` with its `é` as one code point, as one keyboard sends it. */
const COMPOSED_PASSWORD = "caf\u00E9-secret";

/** `café` with its `é` as `e` and a combining accent, as another keyboard sends the same password. */
const DECOMPOSED_PASSWORD = "cafe\u0301-secret";

/** A password whose first letter is a full-width `A`. */
const FULL_WIDTH_PASSWORD = "\uFF21dmin-secret";

/** The same password with a plain `A`, the form NFKC rewrites the full-width one into. */
const PLAIN_LETTER_PASSWORD = "Admin-secret";

function makeManager(config: HashingConfigShape = makeConfig()): HashManager
{
    const drivers: Readonly<Record<HashAlgorithm, HashDriver>> = {
        [HashAlgorithm.Argon2id]: new Argon2idDriver(config.argon2id),
        [HashAlgorithm.Bcrypt]:   new BcryptDriver(config.bcrypt),
        [HashAlgorithm.Scrypt]:   new ScryptDriver(config.scrypt),
        [HashAlgorithm.Pbkdf2]:   new Pbkdf2Driver(config.pbkdf2),
    };
    return new HashManager(config, drivers);
}

describe("HashManager", () => {
    describe("driver() — name-keyed dispatch", () => {
        test("returns the default driver when no name is supplied", () => {
            const manager = makeManager(makeConfig({ default: HashAlgorithm.Bcrypt }));
            expect(manager.driver()).toBeInstanceOf(BcryptDriver);
        });

        test("returns the matching driver for an explicit name", () => {
            const manager = makeManager();
            expect(manager.driver(HashAlgorithm.Scrypt)).toBeInstanceOf(ScryptDriver);
            expect(manager.driver(HashAlgorithm.Pbkdf2)).toBeInstanceOf(Pbkdf2Driver);
            expect(manager.driver(HashAlgorithm.Argon2id)).toBeInstanceOf(Argon2idDriver);
            expect(manager.driver(HashAlgorithm.Bcrypt)).toBeInstanceOf(BcryptDriver);
        });

        test("throws UnsupportedAlgorithmError for a name that isn't a HashAlgorithm member", () => {
            // The runtime guard exists for the case where a string
            // value escapes the union — e.g. coming from config or
            // a JSON payload at the edge.
            const manager = makeManager();
            expect(() => manager.driver("rot13" as HashAlgorithm)).toThrow(UnsupportedAlgorithmError);
        });
    });

    describe("make + verify — defaults to the configured algorithm and round-trips", () => {
        test("make under the default driver produces a verify-able hash for the same plaintext", async () => {
            // The end-to-end happy path: this is what userland's
            // Hash.make / Hash.verify will do.
            const manager = makeManager();
            const stored = await manager.make("hunter2");
            await expect(manager.verify("hunter2", stored)).resolves.toBe(true);
        });

        test("the produced hash carries the default algorithm's PHC prefix — verifying we dispatched to the right driver", async () => {
            const argon2idManager = makeManager(makeConfig({ default: HashAlgorithm.Argon2id }));
            const bcryptManager = makeManager(makeConfig({ default: HashAlgorithm.Bcrypt }));

            const argon2idHash = await argon2idManager.make("test");
            const bcryptHash = await bcryptManager.make("test");

            expect(argon2idHash).toMatch(/^\$argon2id\$/);
            expect(bcryptHash).toMatch(/^\$2b\$/);
        });
    });

    describe("verify — algorithm inferred from stored hash (incremental migration property)", () => {
        test("an Argon2id-default manager still verifies bcrypt hashes — letting users migrate without dual-write logic", async () => {
            // Make a bcrypt hash under a bcrypt-default manager, then
            // verify it under an Argon2id-default manager. This is
            // the realistic post-migration scenario: the default has
            // moved to Argon2id but old bcrypt rows still exist.
            const bcryptManager = makeManager(makeConfig({ default: HashAlgorithm.Bcrypt }));
            const argon2idManager = makeManager(makeConfig({ default: HashAlgorithm.Argon2id }));

            const stored = await bcryptManager.make("hunter2");
            await expect(argon2idManager.verify("hunter2", stored)).resolves.toBe(true);
        });

        test("returns false (does not throw) when the stored hash is unparseable", async () => {
            const manager = makeManager();
            await expect(manager.verify("hunter2", "definitely-not-a-hash")).resolves.toBe(false);
        });

        test("returns false for the wrong plaintext, even under correct algorithm dispatch", async () => {
            const manager = makeManager();
            const stored = await manager.make("hunter2");
            await expect(manager.verify("hunter3", stored)).resolves.toBe(false);
        });
    });

    describe("pepper application — HMAC-SHA512 at the manager boundary", () => {
        test("two managers with different peppers produce non-verifying hashes of the same plaintext", async () => {
            // The contract: the pepper changes the input the driver
            // sees, so hashes produced under pepper A do not verify
            // under pepper B. This is what makes pepper rotation
            // a deliberate cache-invalidation event.
            const peppered = makeManager(makeConfig({ pepper: "first-pepper" }));
            const repeppered = makeManager(makeConfig({ pepper: "second-pepper" }));

            const stored = await peppered.make("hunter2");
            await expect(repeppered.verify("hunter2", stored)).resolves.toBe(false);
        });

        test("a manager with no pepper produces a different hash than one with a pepper, for the same plaintext", async () => {
            // The unpeppered branch hashes the UTF-8 bytes of the
            // plaintext directly; the peppered branch hashes the
            // HMAC output. Different bytes go to the driver in each
            // case, so the produced hashes verify only against their
            // own manager.
            const unpeppered = makeManager(makeConfig({ pepper: "" }));
            const peppered = makeManager(makeConfig({ pepper: "secret" }));

            const unpepperedHash = await unpeppered.make("hunter2");
            const pepperedHash = await peppered.make("hunter2");

            // Each manager only verifies its own outputs.
            await expect(unpeppered.verify("hunter2", unpepperedHash)).resolves.toBe(true);
            await expect(peppered.verify("hunter2", pepperedHash)).resolves.toBe(true);
            // Cross-verification fails — the input the driver sees
            // differs between the two managers.
            await expect(unpeppered.verify("hunter2", pepperedHash)).resolves.toBe(false);
            await expect(peppered.verify("hunter2", unpepperedHash)).resolves.toBe(false);
        });

        test("an empty pepper string is treated as `no pepper configured`", async () => {
            // HashManager's input preparation says a
            // zero-length pepper short-circuits the HMAC step. Two
            // manager instances both with empty pepper should
            // therefore round-trip each other's hashes — a real
            // pepper applied to one would break the round-trip.
            const a = makeManager(makeConfig({ pepper: "" }));
            const b = makeManager(makeConfig({ pepper: "" }));
            const stored = await a.make("hunter2");
            await expect(b.verify("hunter2", stored)).resolves.toBe(true);
        });
    });

    describe("normalisation — one password typed in two Unicode forms is one password, unless the setting or the call says otherwise", () => {
        /** A manager whose `hashing.normalisePasswords` is `normalisePasswords`. */
        function managerNormalising(normalisePasswords: boolean): HashManager
        {
            return makeManager(makeConfig({ normalisePasswords: normalisePasswords }));
        }

        test.each([
            ["setting on, no option", true, undefined],
            ["setting on, normalise true", true, { normalise: true }],
            ["setting on, normalise false", true, { normalise: false }],
            ["setting off, no option", false, undefined],
            ["setting off, normalise true", false, { normalise: true }],
            ["setting off, normalise false", false, { normalise: false }],
        ] as const)("an ASCII password set and checked with %s verifies, and verifies with every other choice too", async (_label, setting, options) => {
            const manager = managerNormalising(setting);
            const stored = await manager.make("correct horse battery staple", options);

            await expect(manager.verify("correct horse battery staple", stored, options)).resolves.toBe(true);
            await expect(managerNormalising(!setting).verify("correct horse battery staple", stored)).resolves.toBe(true);
        });

        test("with the setting on, a password set composed signs in typed decomposed, and the other way round", async () => {
            const manager = managerNormalising(true);

            await expect(manager.verify(DECOMPOSED_PASSWORD, await manager.make(COMPOSED_PASSWORD))).resolves.toBe(true);
            await expect(manager.verify(COMPOSED_PASSWORD, await manager.make(DECOMPOSED_PASSWORD))).resolves.toBe(true);
        });

        test("with the setting on, a password set with a full-width letter is stored as the plain letter: the plain letter is accepted as typed, the full-width form refused as typed", async () => {
            const manager = managerNormalising(true);
            const stored = await manager.make(FULL_WIDTH_PASSWORD);

            await expect(manager.verify(PLAIN_LETTER_PASSWORD, stored, { normalise: false })).resolves.toBe(true);
            await expect(manager.verify(FULL_WIDTH_PASSWORD, stored, { normalise: false })).resolves.toBe(false);
            await expect(manager.verify(FULL_WIDTH_PASSWORD, stored)).resolves.toBe(true);
        });

        test("with the setting on, a password set composed is stored composed: typed decomposed and checked as typed, it is refused", async () => {
            const manager = managerNormalising(true);
            const stored = await manager.make(COMPOSED_PASSWORD);

            await expect(manager.verify(DECOMPOSED_PASSWORD, stored, { normalise: false })).resolves.toBe(false);
            await expect(manager.verify(COMPOSED_PASSWORD, stored, { normalise: false })).resolves.toBe(true);
        });

        test("a make() given normalise false hashes the exact text, which a normalising check of another form refuses", async () => {
            const manager = managerNormalising(true);
            const stored = await manager.make(DECOMPOSED_PASSWORD, { normalise: false });

            await expect(manager.verify(COMPOSED_PASSWORD, stored)).resolves.toBe(false);
            await expect(manager.verify(DECOMPOSED_PASSWORD, stored, { normalise: false })).resolves.toBe(true);
        });

        test.each([
            ["set composed, typed decomposed", COMPOSED_PASSWORD, DECOMPOSED_PASSWORD],
            ["set full-width and normalised, typed full-width", FULL_WIDTH_PASSWORD, FULL_WIDTH_PASSWORD],
        ])("with the setting off, a hash a normalising app made, %s: the check refuses it, and verify() with normalise true accepts it", async (_label, setForm, typedForm) => {
            const stored = await managerNormalising(true).make(setForm);
            const managerCheckingAsTyped = managerNormalising(false);

            await expect(managerCheckingAsTyped.verify(typedForm, stored)).resolves.toBe(false);
            await expect(managerCheckingAsTyped.verify(typedForm, stored, { normalise: true })).resolves.toBe(true);
        });

        test.each([
            ["composed", COMPOSED_PASSWORD, DECOMPOSED_PASSWORD],
            ["with a full-width letter", FULL_WIDTH_PASSWORD, PLAIN_LETTER_PASSWORD],
        ])("with the setting off, a password set %s is checked exactly as typed: the other form is refused and the form it was set in is accepted", async (_label, setForm, otherForm) => {
            const manager = managerNormalising(false);
            const stored = await manager.make(setForm);

            await expect(manager.verify(otherForm, stored)).resolves.toBe(false);
            await expect(manager.verify(setForm, stored)).resolves.toBe(true);
        });

        test("normalisation runs before the pepper, so a peppered app still takes one password typed in two forms", async () => {
            const manager = makeManager(makeConfig({ pepper: "a-pepper-of-the-apps-own", normalisePasswords: true }));

            await expect(manager.verify(DECOMPOSED_PASSWORD, await manager.make(COMPOSED_PASSWORD))).resolves.toBe(true);
        });

        test("a setting left out normalises, as true does", async () => {
            const manager = makeManager(makeConfig());

            await expect(manager.verify(DECOMPOSED_PASSWORD, await manager.make(COMPOSED_PASSWORD))).resolves.toBe(true);
        });

        test.each([
            ["text", "false", "text"],
            ["a number", 1, "a number"],
            ["null", null, "null"],
        ])("a setting of %s fails the manager's construction, and so the boot, with HashingConfigInvalidError naming the setting", (_label, setting, kind) => {
            const refusal = FailureCapture.thrown(
                () => makeManager(makeConfig({ normalisePasswords: setting as unknown as boolean })),
                HashingConfigInvalidError
            );

            expect([refusal.key, refusal.suppliedValue]).toEqual(["hashing.normalisePasswords", kind]);
        });

        test("an option that is not true or false is refused before the stored hash is read: even a hash that is no hash throws, rather than answering false", async () => {
            const manager = makeManager();
            const notTrueOrFalse = { normalise: "yes" } as unknown as PasswordHashOptions;

            const fromVerify = await FailureCapture.rejection(async () => await manager.verify("hunter2", "not-a-hash", notTrueOrFalse), InvalidHashOptionError);
            const fromMake = await FailureCapture.rejection(async () => await manager.make("hunter2", notTrueOrFalse), InvalidHashOptionError);

            expect([fromVerify.optionName, fromMake.optionName]).toEqual(["normalise", "normalise"]);
        });

        test("a hash that is no hash, checked with an option that is true or false, still answers false", async () => {
            await expect(makeManager().verify("hunter2", "not-a-hash", { normalise: false })).resolves.toBe(false);
        });
    });

    describe("text that is not well-formed — a lone surrogate has no UTF-8 form, so it is never hashed or matched", () => {
        test.each([
            ["a lone high surrogate", "Zq7xKv\uD800mPw"],
            ["a lone low surrogate", "Zq7xKv\uDC00mPw"],
            ["a pair in the wrong order", "Zq7xKv\uDC00\uD800mPw"],
            ["a high surrogate at the end", "Zq7xKvmPw\uD83D"],
        ])("make() refuses %s with MalformedPlaintextError, whose message does not repeat the text", async (_shape, plaintext) => {
            const refusal = await FailureCapture.rejection(async () => await makeManager().make(plaintext), MalformedPlaintextError);

            expect(refusal.code).toBe("hashing-malformed-plaintext");
            expect(refusal.message).not.toContain("Zq7xKv");
            expect(refusal.message).not.toContain("mPw");
        });

        test.each([true, false])("with normalisation %p, verify() answers false for a lone surrogate against the hash of the same text holding U+FFFD, which it would encode as", async (normalise) => {
            const manager = makeManager(makeConfig({ normalisePasswords: normalise }));
            const storedHash = await manager.make("pass\uFFFDword");

            expect(await manager.verify("pass\uFFFDword", storedHash)).toBe(true);
            expect(await manager.verify("pass\uD800word", storedHash)).toBe(false);
        });

        test("a surrogate pair, such as an emoji, is well-formed text: it is hashed and matched as any other", async () => {
            const manager = makeManager();
            const storedHash = await manager.make("pass\uD83D\uDE42word");

            expect(await manager.verify("pass\uD83D\uDE42word", storedHash)).toBe(true);
            expect(await manager.verify("pass\uD83Dword", storedHash)).toBe(false);
        });
    });

    describe("needsRehash — algorithm-mismatch overrides per-driver checks", () => {
        test("returns false when stored matches the default algorithm AND its parameters", async () => {
            const manager = makeManager();
            const stored = await manager.make("test");
            expect(manager.needsRehash(stored)).toBe(false);
        });

        test("returns true when stored algorithm differs from the default — forces migration to the default", async () => {
            // Make a bcrypt hash, then check needsRehash against an
            // Argon2id-default manager. Even though the bcrypt hash
            // matches its OWN driver's parameters, the manager flags
            // it for rehash because the default has moved.
            const bcryptManager = makeManager(makeConfig({ default: HashAlgorithm.Bcrypt }));
            const stored = await bcryptManager.make("test");

            const argon2idManager = makeManager(makeConfig({ default: HashAlgorithm.Argon2id }));
            expect(argon2idManager.needsRehash(stored)).toBe(true);
        });

        test("returns true on unparseable input (defensive default)", () => {
            const manager = makeManager();
            expect(manager.needsRehash("garbage")).toBe(true);
        });

        test("returns true when stored matches the default algorithm but uses weaker parameters", async () => {
            const weak = makeManager(makeConfig({
                argon2id: { memoryCost: 8192, timeCost: 1 },
            }));
            const stored = await weak.make("test");

            const strong = makeManager(makeConfig({
                argon2id: { memoryCost: 16384, timeCost: 2 },
            }));
            expect(strong.needsRehash(stored)).toBe(true);
        });
    });

    describe("inspect — delegates to PhcStringParser", () => {
        test("returns parsed HashInfo for a real hash produced by the same manager", async () => {
            const manager = makeManager();
            const stored = await manager.make("test");
            const result = manager.inspect(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            expect(result.value.algorithm).toBe(HashAlgorithm.Argon2id);
        });

        test("returns Result.error for garbage input — never throws", () => {
            const manager = makeManager();
            const result = manager.inspect("garbage");
            expect(result.ok).toBe(false);
        });
    });

    describe("calibrate — only the Argon2id driver is calibratable", () => {
        slowTest("returns an Argon2idHashInfo with the post-calibration parameters", async () => {
            const manager = makeManager();
            const info = await manager.calibrate({ targetMs: 500, maxMemoryMb: 64 });
            expect(info.algorithm).toBe(HashAlgorithm.Argon2id);
            expect(info.memoryCost).toBeGreaterThanOrEqual(8192);
            expect(info.timeCost).toBeGreaterThanOrEqual(1);
        }, 30_000);

        slowTest("calibrate options default to targetMs=200, maxMemoryMb=64 when omitted", async () => {
            // Smoke test that the defaults at least run to completion
            // — we don't pin exact post-cal params because they're
            // host-dependent.
            const manager = makeManager();
            const info = await manager.calibrate();
            expect(info.algorithm).toBe(HashAlgorithm.Argon2id);
        }, 30_000);
    });
});
