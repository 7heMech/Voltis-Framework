import { afterEach, describe, expect, test } from "bun:test";

import { Argon2idDriver } from "@voltis/modules/Hashing/Drivers/Argon2idDriver";
import { HashingError } from "@voltis/modules/Hashing/Errors/HashingError";
import { HashingConfigMissingError } from "@voltis/modules/Hashing/Errors/HashingConfigMissingError";
import { HashingFrameworkModule } from "@voltis/modules/Hashing/HashingFrameworkModule";
import { HashManager } from "@voltis/modules/Hashing/HashManager";
import { getGlobalHashManager, resetGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import { hashingConfig as fixtureDefaults } from "@voltis/modules/Testing/Internal/Hashing/HashingFixtureDefaults";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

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

            const resolved = await container.resolve(HashManager) as HashManager;
            expect(resolved).toBe(getGlobalHashManager());
        });
    });

    describe("boot() — optional calibration step", () => {
        test("when calibration is disabled in config (the default), boot() resolves without doing anything observable", async () => {
            // Confirms the off-by-default contract: a normal Voltis
            // app that ignores the calibration knob should pay no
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
