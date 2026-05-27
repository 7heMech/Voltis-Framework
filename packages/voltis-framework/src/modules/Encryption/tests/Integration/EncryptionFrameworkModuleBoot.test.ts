import { afterEach, describe, expect, test } from "bun:test";

import { EncryptionFrameworkModule } from "@voltis/modules/Encryption/EncryptionFrameworkModule";
import { EncryptionConfigInvalidError } from "@voltis/modules/Encryption/Errors/EncryptionConfigInvalidError";
import { EncryptionConfigMissingError } from "@voltis/modules/Encryption/Errors/EncryptionConfigMissingError";
import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import { EncryptionKeyMissingError } from "@voltis/modules/Encryption/Errors/EncryptionKeyMissingError";
import { InvalidKeyFormatError } from "@voltis/modules/Encryption/Errors/InvalidKeyFormatError";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import {
    getGlobalEncryptionManager,
    hasGlobalEncryptionManager,
    resetGlobalEncryptionManager,
} from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import {
    encryptionConfig as fixtureDefaults,
    TEST_APP_KEY,
} from "@voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { resetGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { KeyManager } from "@voltis/modules/Encryption/KeyManager";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

type OmittableKey =
    | "app.key"
    | "app.previousKeys"
    | "encryption.default"
    | "encryption.drivers"
    | "encryption.drivers.aes-256-cbc";

/**
 * Install a complete, valid config tree (encryption + app) so the
 * framework module's register() reaches its happy path. Individual
 * tests then override specific keys to exercise error branches.
 *
 * The encryption sub-tree is set as a single hierarchical object so
 * `config.has("encryption.drivers")` and
 * `config.has("encryption.drivers.aes-256-cbc")` both traverse
 * naturally. To simulate "the drivers map exists but the
 * aes-256-cbc entry is missing" we set `encryption.drivers = {}`
 * — that's the realistic shape of an operator who deleted the
 * CBC block from their `config/encryption.ts`.
 */
function installFullConfig(overrides: {
    appKey?: string;
    previousKeys?: string;
    encryptionDefault?: EncryptionAlgorithm;
    omitKey?: OmittableKey;
} = {}): void
{
    const repository = installTestConfigRepository();

    // The encryption.* tree.
    if (overrides.omitKey !== "encryption.default")
    {
        repository.set("encryption.default", overrides.encryptionDefault ?? fixtureDefaults.default);
    }

    // For the "encryption.drivers missing" case we don't set the
    // parent at all. For the "aes-256-cbc missing" case we set
    // an empty drivers object so the parent exists but the child
    // does not. Otherwise we set the full drivers tree.
    if (overrides.omitKey === "encryption.drivers")
    {
        // intentionally absent
    }
    else if (overrides.omitKey === "encryption.drivers.aes-256-cbc")
    {
        repository.set("encryption.drivers", {});
    }
    else
    {
        repository.set("encryption.drivers", fixtureDefaults.drivers);
    }

    // The app.* tree (just the encryption-relevant slice).
    if (overrides.omitKey !== "app.key")
    {
        repository.set("app.key", overrides.appKey ?? TEST_APP_KEY);
    }
    if (overrides.omitKey !== "app.previousKeys")
    {
        repository.set("app.previousKeys", overrides.previousKeys ?? "");
    }

    // The framework module logs at INFO during boot — make sure a
    // logger is bound so `log()` does not throw.
    ensureTestLoggerBootstrapped();
}

describe("EncryptionFrameworkModule integration", () =>
{
    afterEach(() =>
    {
        clearGlobalConfigState();
        resetGlobalEncryptionManager();

        // Defensive logger reset. The fail-loud test below calls
        // `resetGlobalLogger()` mid-test to exercise the no-logger
        // branch of the cross-boundary dedup warn. Without this
        // line, the logger slot would stay empty after that test
        // ends, and any subsequent test that didn't call
        // `installFullConfig()` (which re-bootstraps the logger via
        // `ensureTestLoggerBootstrapped()`) would silently hit the
        // no-logger path — a brittle implicit ordering dependency.
        //
        // Resetting unconditionally here makes every test in this
        // suite start with a known clean slate: no logger bound.
        // Tests that need one continue to acquire it explicitly via
        // `installFullConfig()` or `installCapturingLogger()`. The
        // reset is a cheap no-op on the common path (slot already
        // null), so it costs nothing to make the contract explicit.
        resetGlobalLogger();
    });

    describe("register() — required config-key validation", () =>
    {
        test("throws EncryptionConfigMissingError when 'encryption.default' is absent (the complete-absence case)", () =>
        {
            installTestConfigRepository();
            ensureTestLoggerBootstrapped();
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(EncryptionConfigMissingError);
            expect((thrown as EncryptionConfigMissingError).missingKey).toBe("encryption.default");
            // The message must point the operator at the right file.
            expect((thrown as EncryptionConfigMissingError).message).toContain("config/encryption.ts");
        });

        test("throws when 'encryption.drivers' top-level key is missing — partial config still fails loud", () =>
        {
            installFullConfig({ omitKey: "encryption.drivers" });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(EncryptionConfigMissingError);
            expect((thrown as EncryptionConfigMissingError).missingKey).toBe("encryption.drivers");
        });

        test("throws when 'encryption.drivers.aes-256-cbc' specifically is missing — per-driver-block validation", () =>
        {
            installFullConfig({ omitKey: "encryption.drivers.aes-256-cbc" });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(EncryptionConfigMissingError);
            expect((thrown as EncryptionConfigMissingError).missingKey).toBe("encryption.drivers.aes-256-cbc");
        });

        test("throws when 'app.key' is absent from the config tree — the app-level config slice is validated too", () =>
        {
            installFullConfig({ omitKey: "app.key" });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(EncryptionConfigMissingError);
            expect((thrown as EncryptionConfigMissingError).missingKey).toBe("app.key");
        });

        test("throws when 'app.previousKeys' is absent — even though the typical value is empty, the key must exist", () =>
        {
            installFullConfig({ omitKey: "app.previousKeys" });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(EncryptionConfigMissingError);
            expect((thrown as EncryptionConfigMissingError).missingKey).toBe("app.previousKeys");
        });

        test("EncryptionConfigMissingError is catchable as the module-level EncryptionError base — single-handler dispatch works", () =>
        {
            installTestConfigRepository();
            ensureTestLoggerBootstrapped();
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            expect(() => module.register(container)).toThrow(EncryptionError);
        });
    });

    describe("register() — APP_KEY error paths", () =>
    {
        test("throws EncryptionKeyMissingError when APP_KEY is empty string (the most common operator mistake)", () =>
        {
            installFullConfig({ appKey: "" });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(EncryptionKeyMissingError);
            // The message must mention APP_KEY explicitly so the
            // operator can trace it to the env var or config field.
            expect((thrown as EncryptionKeyMissingError).message).toContain("APP_KEY");
        });

        test("throws InvalidKeyFormatError when APP_KEY is missing the 'base64:' prefix (raw base64 without the prefix)", () =>
        {
            installFullConfig({ appKey: "JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=" });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            expect((thrown as InvalidKeyFormatError).reason).toContain("base64:");
        });

        test("throws InvalidKeyFormatError when APP_KEY decodes to the wrong byte length (too short)", () =>
        {
            // 16-byte AES-128 key — wrong size for our 32-byte
            // requirement.
            const tooShort = "base64:" + Buffer.alloc(16, 0xaa).toString("base64");
            installFullConfig({ appKey: tooShort });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            expect((thrown as InvalidKeyFormatError).reason).toContain("32 bytes");
        });
    });

    describe("register() — invalid encryption.default", () =>
    {
        test("throws EncryptionConfigInvalidError when the configured default is not a registered driver", () =>
        {
            // Set the default to a value that isn't in the
            // EncryptionAlgorithm union (we cast to bypass TS so
            // we can simulate an operator misconfiguration).
            installFullConfig({ encryptionDefault: "rot13-cipher" as EncryptionAlgorithm });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(EncryptionConfigInvalidError);
            const error = thrown as EncryptionConfigInvalidError;
            expect(error.key).toBe("encryption.default");
            expect(error.reason).toContain("rot13-cipher");
            // The error must enumerate the available drivers so
            // the operator sees the menu of valid choices.
            expect(error.reason).toContain("Available drivers");
        });
    });

    describe("register() — happy path", () =>
    {
        test("publishes an EncryptionManager on the global accessor", () =>
        {
            installFullConfig();
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            expect(hasGlobalEncryptionManager()).toBe(false);
            module.register(container);

            expect(hasGlobalEncryptionManager()).toBe(true);
            expect(getGlobalEncryptionManager()).toBeInstanceOf(EncryptionManager);
        });

        test("registers the EncryptionManager on the container — async resolution returns the same instance the global accessor holds", async () =>
        {
            installFullConfig();
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            // The container exposes services via async resolve.
            // The global accessor holds the same singleton, so
            // both paths must return the identical instance.
            const fromContainer = await container.resolve(EncryptionManager);
            const fromGlobal = getGlobalEncryptionManager();
            expect(fromContainer).toBe(fromGlobal);
        });

        test("the registered manager is a working encryption pipeline (encrypt → decrypt round-trips)", async () =>
        {
            installFullConfig();
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            const manager = getGlobalEncryptionManager();
            const token = await manager.encrypt("boot-test");
            await expect(manager.decrypt(token)).resolves.toBe("boot-test");
        });
    });

    describe("register() — APP_PREVIOUS_KEYS handling", () =>
    {
        test("a previous-keys entry whose kid matches the current APP_KEY is silently dropped (dedup across current/previous boundary), and the dedup is announced via a single operator-facing warn naming the colliding kid", async () =>
        {
            // The cross-boundary dedup warn is the ONLY operator-
            // facing signal that the operator put the same key
            // value into both APP_KEY and APP_PREVIOUS_KEYS. The
            // previous shape of this test asserted no-throw + a
            // published manager but never read the warn — a
            // regression that silently dropped (or doubled) the
            // warn would pass green and the operator's config
            // mistake would go unannounced. Capture the log
            // output and pin both the count and the content.
            //
            // Same value as APP_KEY: both produce the same kid,
            // so the dedup filter drops the previous-keys entry.
            // The boot completes; nothing throws; the manager is
            // published.
            installFullConfig({ previousKeys: TEST_APP_KEY });

            // Swap the bootstrap-default logger
            // (`ensureTestLoggerBootstrapped` is called inside
            // `installFullConfig`) for a capturing one so the
            // warn lands somewhere we can read.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const module = new EncryptionFrameworkModule();
                const container = createTestServiceContainer();

                expect(() => module.register(container)).not.toThrow();
                expect(hasGlobalEncryptionManager()).toBe(true);

                // Logger writes are queued — drain before reading.
                await flushTestLogger();

                // Exactly one warn for this case. The intra-list
                // dedup warn lives in
                // `KeyManager.parsePreviousKeysList` and only
                // fires when the SAME kid appears twice WITHIN
                // APP_PREVIOUS_KEYS; this scenario has a single
                // previous-keys entry, so that branch doesn't
                // fire here. Pinning the count to 1 catches a
                // regression that accidentally double-emits the
                // cross-boundary warn (e.g. by failing to set-
                // gate the if-branch) as well as one that drops
                // it entirely.
                const warns = transport.records().filter((record) => record.level === LogLevel.WARN);
                expect(warns.length).toBe(1);

                const record = warns[0]!;
                // Names the colliding kid so the operator can
                // grep their `.env` for the matching key.
                const expectedKid = KeyManager.parseAppKey(TEST_APP_KEY).kid;
                expect(record.message).toContain(expectedKid);
                // Names the config variable so the message is
                // self-locating for an operator who doesn't read
                // framework source.
                expect(record.message).toContain("APP_PREVIOUS_KEYS");
                expect(record.message).toContain("APP_KEY");
                // The framing must say it's a duplicate being
                // dropped, not just "something happened".
                expect(record.message).toContain("ignoring");
            }
            finally
            {
                restore();
            }
        });

        test("cross-boundary dedup path FAILS LOUD with a domain-specific error when no global logger is bound", () =>
        {
            // Mirror of the KeyManager fail-loud test for the
            // intra-list dedup path — same fail-loud principle
            // applied to the cross-boundary dedup warn in
            // `EncryptionFrameworkModule.register()`. Both warns
            // sit in the same boot flow with the same boot-order
            // dependency on Logging, so their defensive shape
            // must match: silent-drop on missing logger would
            // hide both the operator's config mistake AND the
            // framework boot-order bug.
            //
            // Tear down the bootstrap-default logger that
            // `installFullConfig` installs so we hit the no-
            // logger branch.
            installFullConfig({ previousKeys: TEST_APP_KEY });
            resetGlobalLogger();

            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(Error);
            const message = (thrown as Error).message;

            // Names the calling site so the failure is
            // diagnosable without reading source.
            expect(message).toContain("EncryptionFrameworkModule.register");
            expect(message).toContain("cross-boundary");
            // Names the actual framework dependency.
            expect(message).toContain("LoggingFrameworkModule");
            expect(message).toContain("EncryptionFrameworkModule");
            expect(message).toContain("FrameworkModules.ts");
            // Hints at the test-side fix (the most common local
            // failure mode).
            expect(message).toContain("ensureTestLoggerBootstrapped");

            // Regression guard: must NOT degrade into the
            // generic `getGlobalLogger` bootstrap string. If a
            // future refactor removes the hasGlobalLogger gate,
            // the throw still happens (via `log()`'s own guard)
            // but the message becomes generic — the loud-failure
            // contract here is specifically about preserving the
            // domain framing.
            expect(message).not.toContain("default bootstrap");
        });

        test("a structurally-malformed APP_PREVIOUS_KEYS entry throws InvalidKeyFormatError naming the entry index", () =>
        {
            installFullConfig({ previousKeys: "not-a-valid-key" });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            let thrown: unknown = null;
            try { module.register(container); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidKeyFormatError);
            // Index #1 (1-indexed) since it's the first entry.
            expect((thrown as InvalidKeyFormatError).reason).toContain("#1");
        });

        test("a valid, distinct previous-keys entry survives the dedup filter and is wired into the KeyManager", () =>
        {
            // A distinct second key (different kid from
            // TEST_APP_KEY). Passes through; KeyManager later
            // resolves payloads with this kid as wasRotated=true.
            const secondaryKey = "base64:WtEN6KOBnA1Q2Y5+iSJRbtJrk9HucW1dCxa1NdL6sJI=";
            installFullConfig({ previousKeys: secondaryKey });
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();

            expect(() => module.register(container)).not.toThrow();
        });
    });

    describe("boot() — declared as no-op per the always-declare convention", () =>
    {
        test("boot() can be invoked after register() without side effects (no throw, no rebind)", () =>
        {
            installFullConfig();
            const module = new EncryptionFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            const managerBeforeBoot = getGlobalEncryptionManager();
            expect(() => module.boot(container)).not.toThrow();

            // boot does NOT replace the manager — the same
            // instance bound in register() is still there.
            expect(getGlobalEncryptionManager()).toBe(managerBeforeBoot);
        });
    });
});
