import { afterEach, describe, expect, test } from "bun:test";

import { Argon2idDriver } from "#voltis/modules/Hashing/Drivers/Argon2idDriver";
import { HashingError } from "#voltis/modules/Hashing/Errors/HashingError";
import { HashingConfigBelowMinimumError } from "#voltis/modules/Hashing/Errors/HashingConfigBelowMinimumError";
import { HashingConfigInvalidError } from "#voltis/modules/Hashing/Errors/HashingConfigInvalidError";
import { HashingConfigMissingError } from "#voltis/modules/Hashing/Errors/HashingConfigMissingError";
import { HashingFrameworkModule } from "#voltis/modules/Hashing/HashingFrameworkModule";
import { HashManager } from "#voltis/modules/Hashing/HashManager";
import { getGlobalHashManager, resetGlobalHashManager } from "#voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import { hashingConfig as fixtureDefaults } from "#voltis/modules/Testing/Internal/Hashing/HashingFixtureDefaults";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

// Gate the calibration-enabled case behind `VOLTIS_TEST_SLOW=true` —
// it runs a real Argon2id benchmark loop and takes several seconds.
// All other cases here are fast and remain in the default suite.
const slowTest = test.skipIf(slowTestsEnabled() === false);

describe("HashingFrameworkModule integration", () => {
    afterEach(() =>
    {
        // Reset shared global state so test order doesn't matter and
        // a failure in one case doesn't poison the next.
        clearGlobalConfigState();
        resetGlobalHashManager();
    });

    describe("register() — error paths when the userland config is incomplete", () => {
        test("throws HashingConfigMissingError when `hashing.default` is absent (a missing config/hashing.ts)", () => {
            // The complete-absence case — no `config/hashing.ts`
            // file in the userland app at all. The first required
            // key checked is `hashing.default`, so the error names
            // that.
            installTestConfigRepository();

            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();

            try
            {
                module.register(container);
                throw new Error("expected HashingConfigMissingError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigMissingError);
                const configMissing = error as HashingConfigMissingError;
                expect(configMissing.missingKey).toBe("hashing.default");
                expect(configMissing.message).toContain("config/hashing.ts");
            }
        });

        test("throws when any individual driver sub-tree is missing — confirms the per-key validation, not just the top-level check", () => {
            // Partial config (e.g. someone removed the `bcrypt` block
            // by mistake) should still fail loud, not silently
            // construct a driver from undefined parameters.
            const repository = installTestConfigRepository();
            repository.set("hashing.default", HashAlgorithm.Argon2id);
            repository.set("hashing.pepper", "");
            repository.set("hashing.argon2id", fixtureDefaults.argon2id);
            // bcrypt deliberately missing
            repository.set("hashing.scrypt", fixtureDefaults.scrypt);
            repository.set("hashing.pbkdf2", fixtureDefaults.pbkdf2);
            repository.set("hashing.legacyWarnings", false);

            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();

            try
            {
                module.register(container);
                throw new Error("expected HashingConfigMissingError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigMissingError);
                expect((error as HashingConfigMissingError).missingKey).toBe("hashing.bcrypt");
            }
        });

        test("HashingConfigMissingError is catchable as the module-level HashingError base — single-handler dispatch works", () => {
            // The shared family base lets userland mount one
            // `{ exceptions: [HashingError], handler: ... }` mapping
            // and catch every hashing failure mode. Confirm the
            // prototype chain.
            installTestConfigRepository();
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            expect(() => module.register(container)).toThrow(HashingError);
        });
    });

    describe("register() — work-factor minimum enforcement (security floors per OWASP / RFC)", () => {
        // The enforcement runs BEFORE driver construction; each test
        // installs a full config tree with exactly one setting below its
        // floor and confirms the framework module refuses to register
        // a driver under those parameters. Per the "Pin the failure
        // path" rule: every assertion names the offending config key
        // + the offending value via the error's typed fields, so a
        // refactor that moved the rejection elsewhere would fail
        // these tests rather than silently pass under a different
        // rejection.

        test("PBKDF2-HMAC-SHA256 below 600_000 iterations is rejected at boot — OWASP minimum for SHA-256", () => {
            installFullHashingConfigWithPbkdf2({ iterations: 599_999, digest: "sha256" });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();

            try
            {
                module.register(container);
                throw new Error("expected HashingConfigBelowMinimumError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigBelowMinimumError);
                const typed = error as HashingConfigBelowMinimumError;
                expect(typed.key).toBe("hashing.pbkdf2.iterations");
                expect(typed.suppliedValue).toBe(599_999);
                expect(typed.minimum).toBe(600_000);
                expect(typed.message).toContain("SHA256");
            }
        });

        test("PBKDF2-HMAC-SHA512 below 210_000 iterations is rejected at boot — OWASP minimum for SHA-512 (lower than SHA-256 because each iteration is more expensive)", () => {
            installFullHashingConfigWithPbkdf2({ iterations: 209_999, digest: "sha512" });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();

            try
            {
                module.register(container);
                throw new Error("expected HashingConfigBelowMinimumError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigBelowMinimumError);
                const typed = error as HashingConfigBelowMinimumError;
                expect(typed.key).toBe("hashing.pbkdf2.iterations");
                expect(typed.minimum).toBe(210_000);
                expect(typed.message).toContain("SHA512");
            }
        });

        test("PBKDF2 at the OWASP minimum passes — boundary case, must not over-reject", () => {
            // Exact-equal-to-floor must succeed; a `<=` instead of `<`
            // in the validator would have flipped this to a rejection
            // and broken every userland app sitting exactly at OWASP.
            installFullHashingConfigWithPbkdf2({ iterations: 210_000, digest: "sha512" });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            expect(() => module.register(container)).not.toThrow();
        });

        test("bcrypt rounds below 10 are rejected at boot — practical industry baseline", () => {
            installFullHashingConfigWithBcrypt({ rounds: 9 });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();

            try
            {
                module.register(container);
                throw new Error("expected HashingConfigBelowMinimumError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigBelowMinimumError);
                const typed = error as HashingConfigBelowMinimumError;
                expect(typed.key).toBe("hashing.bcrypt.rounds");
                expect(typed.suppliedValue).toBe(9);
                expect(typed.minimum).toBe(10);
            }
        });

        test("bcrypt rounds exactly at the floor (10) passes — boundary case", () => {
            installFullHashingConfigWithBcrypt({ rounds: 10 });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            expect(() => module.register(container)).not.toThrow();
        });

        test("scrypt cost below 16384 is rejected at boot — RFC 7914 §2 interactive baseline", () => {
            installFullHashingConfigWithScrypt({ cost: 8192 });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();

            try
            {
                module.register(container);
                throw new Error("expected HashingConfigBelowMinimumError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigBelowMinimumError);
                const typed = error as HashingConfigBelowMinimumError;
                expect(typed.key).toBe("hashing.scrypt.cost");
                expect(typed.suppliedValue).toBe(8192);
                expect(typed.minimum).toBe(16384);
                expect(typed.message).toContain("RFC 7914");
            }
        });

        test("scrypt cost exactly at the floor (16384) passes — boundary case", () => {
            installFullHashingConfigWithScrypt({ cost: 16384 });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            expect(() => module.register(container)).not.toThrow();
        });

        test("scrypt cost above the floor but NOT a power of two is rejected at boot — RFC 7914 requires N to be a power of two", () => {
            // The reviewer's flagged case: a hand-edited `cost: 16000`
            // gets past the >= 16384 minimum check (well, 16000 doesn't
            // — but 16385 / 25000 do, and they're not powers of two).
            // The PHC scrypt format encodes cost as log2(N) and
            // `node:crypto.scrypt` rejects non-PoT values at runtime,
            // but only on the first `Hash.make` call, with an opaque
            // node:crypto error. Boot-time rejection with a
            // module-specific error names the offending config key
            // and the constraint clearly.
            //
            // Pin the rejection path via the typed error fields
            // (per the "pin the failure path" rule) so a regression
            // that absorbed this case into the below-minimum error
            // type would fail this test loudly.
            installFullHashingConfigWithScrypt({ cost: 25_000 });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();

            try
            {
                module.register(container);
                throw new Error("expected HashingConfigInvalidError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigInvalidError);
                const typed = error as HashingConfigInvalidError;
                expect(typed.key).toBe("hashing.scrypt.cost");
                expect(typed.suppliedValue).toBe(25_000);
                expect(typed.requirement).toBe("must be a power of two");
                expect(typed.message).toContain("RFC 7914");
            }
        });

        test("scrypt cost just-above-floor non-power-of-two (16385) is also rejected — the check fires on the value, not on how close it is to a power of two", () => {
            // 16385 is exactly the floor + 1. Confirms the predicate
            // is "is cost a power of two?" not "is cost within some
            // tolerance of a power of two?" — `Number.isInteger(Math.log2(16385))`
            // is `false` because log2(16385) ≈ 14.0001.
            installFullHashingConfigWithScrypt({ cost: 16_385 });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();

            try
            {
                module.register(container);
                throw new Error("expected HashingConfigInvalidError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigInvalidError);
                expect((error as HashingConfigInvalidError).suppliedValue).toBe(16_385);
            }
        });

        test("scrypt cost = 32768 (next legal power of two above the floor) passes — confirms the check accepts every power of two, not just the floor value", () => {
            // Without this, the previous boundary test (16384 passes)
            // would leave open the question "does only the exact floor
            // value pass, or does the predicate genuinely accept all
            // powers of two ≥ 16384?". Pinning a different PoT
            // closes that gap.
            installFullHashingConfigWithScrypt({ cost: 32_768 });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            expect(() => module.register(container)).not.toThrow();
        });

        test("HashingConfigInvalidError is catchable as the module-level HashingError base — single-handler dispatch covers it alongside missing/below-minimum failures", () => {
            installFullHashingConfigWithScrypt({ cost: 25_000 });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            expect(() => module.register(container)).toThrow(HashingError);
        });

        test("HashingConfigBelowMinimumError is catchable as the module-level HashingError base — one userland handler covers it", () => {
            // Same family-base property as HashingConfigMissingError —
            // a userland mapping for HashingError catches the
            // below-minimum case too, so the auth layer only needs
            // one mapping to cover every hashing boot failure.
            installFullHashingConfigWithPbkdf2({ iterations: 1, digest: "sha256" });
            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            expect(() => module.register(container)).toThrow(HashingError);
        });
    });

    describe("register() — happy path wires the manager onto the global accessor and the container", () => {
        test("after register(), getGlobalHashManager() returns the constructed HashManager (the static facade is ready)", () => {
            // The static Hash facade reads through the global
            // accessor — without the publish step, every Hash.* call
            // would throw. This is the wire-up under test.
            installFullHashingConfig();

            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            expect(getGlobalHashManager()).toBeInstanceOf(HashManager);
        });

        test("the manager registered on the container resolves to the same instance as the global accessor (single source of truth)", async () => {
            // Userland that constructor-injects `HashManager` should
            // get the same backing instance the static facade
            // exposes. Otherwise calibrate() on one wouldn't affect
            // the other and we'd have a split-brain problem.
            installFullHashingConfig();

            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            // No `as HashManager` cast here — the natural call must
            // type-check on its own. `container.resolve(HashManager)`
            // returns `Promise<HashManager>` via `ServiceToken<T>`'s
            // generic inference, and `HashManager`'s typed constructor
            // (`(config, drivers)`) must be assignable to the token's
            // `ServiceConstructor<HashManager>` shape. A regression
            // that re-narrows `ServiceConstructor` to `unknown[]` or
            // drops the `abstract new` form would surface as a TS
            // error on this exact line — a passive type-level
            // regression guard for the variance fix.
            const resolved = await container.resolve(HashManager);
            expect(resolved).toBe(getGlobalHashManager());
        });
    });

    describe("boot() — optional calibration step", () => {
        test("when calibration is disabled in config (the default), boot() resolves without doing anything observable", async () => {
            // Confirms the off-by-default contract: a normal Voltis
            // app that ignores the calibration option should pay no
            // boot cost from this module.
            installFullHashingConfig({
                calibrate: { enabled: false, targetMs: 200, maxMemoryMb: 64 },
            });

            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            const before = Date.now();
            await module.boot(container);
            const after = Date.now();

            // No real bound; just confirm it completed quickly.
            // A real calibration run would take 100ms+.
            expect(after - before).toBeLessThan(50);
        });

        test("when calibration is enabled but the default driver is NOT Argon2id, boot() skips calibration entirely", async () => {
            // Regression: pre-fix, boot() only short-circuited on
            // `calibrate.enabled === false` and ignored the default
            // driver. A deployment configured with `default: 'bcrypt'`
            // (or scrypt/pbkdf2) that left `argon2id.calibrate.enabled:
            // true` from a previous setup would run the full Argon2id
            // calibration loop at every boot, mutate the unused
            // Argon2id driver in place, log a misleading "Argon2id
            // calibrated..." line, and could fatally fail boot with
            // `CalibrationFailedError` on hosts whose memory budget
            // is fine for the actually-used driver but tight for
            // Argon2id.
            //
            // The fix adds `hashingConfig.default !== HashAlgorithm.Argon2id`
            // to the short-circuit. To pin that branch specifically
            // (not just "boot completed quickly"), we assert two
            // properties that calibration would mutate if it ran:
            //   1. The Argon2id driver's working params remain
            //      identical to what `register()` constructed from
            //      config — calibration mutates them in place via
            //      `updateCalibratedParameters`, so untouched values
            //      prove the calibration code path didn't execute.
            //   2. Boot duration stays under 50ms, which a real
            //      calibration run (probe × iterations) cannot.
            installBcryptDefaultHashingConfig();

            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            const driver = getGlobalHashManager().driver(HashAlgorithm.Argon2id) as Argon2idDriver;
            const memoryCostBefore = driver.memoryCost;
            const timeCostBefore = driver.timeCost;

            const before = Date.now();
            await module.boot(container);
            const after = Date.now();

            // (1) Boot is fast because no calibration ran.
            expect(after - before).toBeLessThan(50);
            // (2) Argon2id driver's params are exactly what they
            // were after register() — calibration never touched
            // them. If the bug returns, calibration would mutate
            // these and at least one assertion would fail.
            expect(driver.memoryCost).toBe(memoryCostBefore);
            expect(driver.timeCost).toBe(timeCostBefore);
        });

        slowTest("when calibration IS enabled, boot() runs it and the driver's params end up reflecting the result", async () => {
            // The end-to-end calibration story: opt in via config,
            // and the Argon2id driver's params get mutated. We
            // don't pin exact post-cal values (they're host-dependent)
            // but we can confirm they changed in a sensible direction.
            //
            // The boot path logs the calibrated parameters via
            // `log().info(...)`, so the Logger has to be bound for
            // the call to succeed — production wires it up by Phase
            // 1 of the framework bootstrap, but in this isolated
            // test we install a stub explicitly.
            ensureTestLoggerBootstrapped();
            installFullHashingConfig({
                calibrate: { enabled: true, targetMs: 500, maxMemoryMb: 64 },
            });

            const module = new HashingFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            await module.boot(container);

            // After calibration, the manager's Argon2id driver has
            // parameters that the calibrator selected for this host.
            // We can observe them indirectly via `Hash.make` →
            // inspect.
            const manager = getGlobalHashManager();
            const stored = await manager.make("calibration-test");
            const info = manager.inspect(stored);
            expect(info.ok).toBe(true);
            if (info.ok === false) throw new Error("unreachable");
            if (info.value.algorithm !== HashAlgorithm.Argon2id) throw new Error("type guard failed");
            // Either memoryCost or timeCost scaled up from the
            // fixture starting values.
            const scaled =
                info.value.memoryCost > fixtureDefaults.argon2id.memoryCost ||
                info.value.timeCost > fixtureDefaults.argon2id.timeCost;
            expect(scaled).toBe(true);
        }, 30_000);
    });
});

/**
 * Helper: install a fresh ConfigRepository and populate it with the
 * full `hashing.*` sub-tree the framework module expects. Optionally
 * overrides the Argon2id `calibrate` block — the most common
 * variable across these tests.
 *
 * Owns the repository install itself; call this on its own, not
 * after a separate `installTestConfigRepository()`.
 */
function installFullHashingConfig(argon2idOverrides: { calibrate?: { enabled: boolean; targetMs: number; maxMemoryMb: number } } = {}): void
{
    const argon2idConfig = {
        ...fixtureDefaults.argon2id,
        ...argon2idOverrides,
    };
    const repository = installTestConfigRepository();
    repository.set("hashing.default", fixtureDefaults.default);
    repository.set("hashing.pepper", fixtureDefaults.pepper);
    repository.set("hashing.argon2id", argon2idConfig);
    repository.set("hashing.bcrypt", fixtureDefaults.bcrypt);
    repository.set("hashing.scrypt", fixtureDefaults.scrypt);
    repository.set("hashing.pbkdf2", fixtureDefaults.pbkdf2);
    repository.set("hashing.legacyWarnings", fixtureDefaults.legacyWarnings);
}

/**
 * Variants of `installFullHashingConfig` that override one driver's
 * config block to a specific shape (used by the work-factor-minimum
 * enforcement tests, which need to install a config where exactly one
 * setting is below its floor while the others remain valid).
 */
function installFullHashingConfigWithPbkdf2(pbkdf2Overrides: { iterations: number; digest: "sha256" | "sha384" | "sha512" }): void
{
    const repository = installTestConfigRepository();
    repository.set("hashing.default", fixtureDefaults.default);
    repository.set("hashing.pepper", fixtureDefaults.pepper);
    repository.set("hashing.argon2id", fixtureDefaults.argon2id);
    repository.set("hashing.bcrypt", fixtureDefaults.bcrypt);
    repository.set("hashing.scrypt", fixtureDefaults.scrypt);
    repository.set("hashing.pbkdf2", { ...fixtureDefaults.pbkdf2, ...pbkdf2Overrides });
    repository.set("hashing.legacyWarnings", fixtureDefaults.legacyWarnings);
}

function installFullHashingConfigWithBcrypt(bcryptOverrides: { rounds: number }): void
{
    const repository = installTestConfigRepository();
    repository.set("hashing.default", fixtureDefaults.default);
    repository.set("hashing.pepper", fixtureDefaults.pepper);
    repository.set("hashing.argon2id", fixtureDefaults.argon2id);
    repository.set("hashing.bcrypt", { ...fixtureDefaults.bcrypt, ...bcryptOverrides });
    repository.set("hashing.scrypt", fixtureDefaults.scrypt);
    repository.set("hashing.pbkdf2", fixtureDefaults.pbkdf2);
    repository.set("hashing.legacyWarnings", fixtureDefaults.legacyWarnings);
}

function installFullHashingConfigWithScrypt(scryptOverrides: { cost: number }): void
{
    const repository = installTestConfigRepository();
    repository.set("hashing.default", fixtureDefaults.default);
    repository.set("hashing.pepper", fixtureDefaults.pepper);
    repository.set("hashing.argon2id", fixtureDefaults.argon2id);
    repository.set("hashing.bcrypt", fixtureDefaults.bcrypt);
    repository.set("hashing.scrypt", { ...fixtureDefaults.scrypt, ...scryptOverrides });
    repository.set("hashing.pbkdf2", fixtureDefaults.pbkdf2);
    repository.set("hashing.legacyWarnings", fixtureDefaults.legacyWarnings);
}

/**
 * Variant of `installFullHashingConfig` that pins `default: 'bcrypt'`
 * and leaves `argon2id.calibrate.enabled: true` — the exact shape that
 * triggered the regression the gate-on-default-driver fix repairs.
 * Used by the test that pins boot() skipping calibration when the
 * default driver isn't Argon2id.
 */
function installBcryptDefaultHashingConfig(): void
{
    const repository = installTestConfigRepository();
    repository.set("hashing.default", HashAlgorithm.Bcrypt);
    repository.set("hashing.pepper", fixtureDefaults.pepper);
    repository.set("hashing.argon2id", {
        ...fixtureDefaults.argon2id,
        // Deliberately ENABLED — the gate should still skip
        // calibration because the default driver isn't Argon2id.
        calibrate: { enabled: true, targetMs: 200, maxMemoryMb: 64 },
    });
    repository.set("hashing.bcrypt", fixtureDefaults.bcrypt);
    repository.set("hashing.scrypt", fixtureDefaults.scrypt);
    repository.set("hashing.pbkdf2", fixtureDefaults.pbkdf2);
    repository.set("hashing.legacyWarnings", fixtureDefaults.legacyWarnings);
}
