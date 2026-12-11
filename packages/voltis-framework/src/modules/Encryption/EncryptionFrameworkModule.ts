import { config } from "#voltis/modules/Config/Helpers/config";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { EncryptionConfigShape } from "#voltis/modules/Encryption/Config/EncryptionConfig";
import { AesCbcHmacDriver } from "#voltis/modules/Encryption/Drivers/AesCbcHmacDriver";
import { AesGcmDriver } from "#voltis/modules/Encryption/Drivers/AesGcmDriver";
import { ChaCha20Poly1305Driver } from "#voltis/modules/Encryption/Drivers/ChaCha20Poly1305Driver";
import type { EncryptionDriver } from "#voltis/modules/Encryption/Drivers/EncryptionDriver";
import { EncryptionConfigInvalidError } from "#voltis/modules/Encryption/Errors/EncryptionConfigInvalidError";
import { EncryptionConfigMissingError } from "#voltis/modules/Encryption/Errors/EncryptionConfigMissingError";
import { EncryptionKeyMissingError } from "#voltis/modules/Encryption/Errors/EncryptionKeyMissingError";
import { setGlobalEncryptionManager } from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { IvGenerator } from "#voltis/modules/Encryption/Internal/IvGenerator";
import { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { KeyManager } from "#voltis/modules/Encryption/KeyManager";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { hasGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";

/**
 * Config keys this module reads at boot. Each is `getOrFail`-backed
 * (no framework-side default) so a missing key surfaces immediately
 * with `EncryptionConfigMissingError` rather than later as opaque
 * `undefined`-traversal failures from inside a driver constructor.
 *
 * Only `aes-256-cbc` appears in the driver-level list because it
 * is the only driver with user-facing tunables in v1 (`hmac`). The
 * three AEAD drivers (GCM x2, ChaCha20-Poly1305) have no v1
 * tunables — their auth tag length is hardcoded at 16 bytes
 * (NIST SP 800-38D recommended) and is derived from the payload
 * itself on decrypt. See the "Format-config rotation safety"
 * section of the encryption module plan.
 */
const REQUIRED_ENCRYPTION_CONFIG_KEYS: readonly string[] = [
    "encryption.default",
    "encryption.drivers",
    "encryption.drivers.aes-256-cbc",
];

/**
 * Application-level keys read by `KeyManager`. Application
 * identity, not encryption configuration — see the plan's
 * "APP_KEY lives in `config/app.ts`" rationale.
 */
const REQUIRED_APP_KEY_CONFIG_KEYS: readonly string[] = [
    "app.key",
    "app.previousKeys",
];

/**
 * Shape of the slice of `config/app.ts` the encryption module
 * reads. Used for typed access via `config.getOrFail<...>("app")`.
 */
type AppKeyConfigSlice = {
    readonly key: string;
    readonly previousKeys: string;
};

/**
 * Wires the Encryption module into the framework:
 *
 *   - `register()`         validates required config keys, parses
 *                          APP_KEY and APP_PREVIOUS_KEYS into typed
 *                          `KeyMaterial` records, instantiates
 *                          every driver, builds the singleton
 *                          `EncryptionManager`, publishes it to the
 *                          global accessor (so the static `Lockbox`
 *                          facade can read it without container
 *                          round-trips), and registers it on the
 *                          container under the type name
 *                          `"EncryptionManager"`.
 *
 *   - `boot()`             v1 has no post-config work. The override
 *                          is declared as a documented no-op
 *                          (matching the always-declare-boot()
 *                          convention) so a future contributor has
 *                          an obvious place to land eager
 *                          post-config setup if one ever surfaces.
 *
 * Position in `FrameworkModules.ts`: registered after
 * `HashingFrameworkModule`. The Encryption module's `KeyManager`
 * calls `Hasher.hkdf(...)` and `Hasher.sha256(...)`, both of which
 * are stateless and work without Hashing being booted — but
 * ordering after Hashing makes the dependency direction obvious to
 * readers and prevents accidental reordering.
 */
export class EncryptionFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "EncryptionFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        // Fail-loud presence check on every required key. Each key
        // is `getOrFail`-backed downstream so a missing one would
        // surface as an opaque error inside a constructor; this
        // upfront loop names the offending key clearly.
        for (const requiredKey of REQUIRED_ENCRYPTION_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new EncryptionConfigMissingError(requiredKey);
            }
        }
        
        for (const requiredKey of REQUIRED_APP_KEY_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new EncryptionConfigMissingError(requiredKey);
            }
        }

        const encryptionConfig = config.getOrFail<EncryptionConfigShape>("encryption");
        const appConfig = config.getOrFail<AppKeyConfigSlice>("app");

        // APP_KEY: empty value triggers the specific "missing"
        // error (clearer than InvalidKeyFormatError for the
        // common case of operators forgetting to set it). Any
        // present-but-malformed value falls through to
        // parseAppKey's InvalidKeyFormatError.
        if (typeof appConfig.key !== "string" || appConfig.key.length === 0)
        {
            throw new EncryptionKeyMissingError();
        }
        const currentKey = KeyManager.parseAppKey(appConfig.key);

        // APP_PREVIOUS_KEYS: parsePreviousKeysList does the heavy
        // lifting (validation + intra-list deduplication). The
        // additional filter here drops any previous-keys entry
        // whose kid matches the current APP_KEY — a duplicate
        // across the current/previous boundary that
        // parsePreviousKeysList can't catch on its own.
        const rawPreviousKeys = KeyManager.parsePreviousKeysList(appConfig.previousKeys);
        const previousKeys = rawPreviousKeys.filter((entry) => entry.kid !== currentKey.kid);
        if (previousKeys.length !== rawPreviousKeys.length)
        {
            // Mirror of the fail-loud gate inside
            // `KeyManager.parsePreviousKeysList` for the intra-list
            // dedup warn — both warns sit in the same boot flow
            // and have the same boot-order dependency on
            // LoggingFrameworkModule, so the defensive shape must
            // be symmetric. Asymmetry here would invite a future
            // contributor to copy the wrong half.
            //
            // The cross-boundary warn is the only operator-facing
            // signal that the same key value appears in both
            // APP_KEY and APP_PREVIOUS_KEYS — a real config
            // mistake. Silently dropping it would hide both that
            // mistake AND the framework boot-order bug that
            // produced the missing logger.
            if (hasGlobalLogger() === false)
            {
                throw new Error(
                    "EncryptionFrameworkModule.register(): cannot emit cross-boundary " +
                    "duplicate-kid advisory — no global logger is bound. This is a " +
                    "framework-level bug: LoggingFrameworkModule must register before " +
                    "EncryptionFrameworkModule in FrameworkModules.ts. If you are calling " +
                    "this method from a test, bind a logger via ensureTestLoggerBootstrapped() " +
                    "or installCapturingLogger() before invoking it."
                );
            }

            log().channel("Encryption").warn(
                `APP_PREVIOUS_KEYS contains an entry whose kid matches the current APP_KEY ('${currentKey.kid}'); ignoring the duplicate.`
            );
        }

        // Single IvGenerator shared across all AEAD drivers — the
        // counter-based uniqueness guarantee depends on a single
        // per-process counter, so giving each driver its own
        // generator would defeat the purpose.
        const ivGenerator = new IvGenerator();

        // All four ciphers register unconditionally. The
        // ChaCha20-Poly1305 driver is backed by `@noble/ciphers`
        // (pure-JS) rather than `node:crypto`, so it works
        // identically across every runtime — no probe, no
        // graceful-degrade path. See ChaCha20Poly1305Driver's
        // JSDoc for the rationale.
        const drivers: Partial<Record<EncryptionAlgorithm, EncryptionDriver>> = {
            [EncryptionAlgorithm.Aes256Gcm]:        new AesGcmDriver(EncryptionAlgorithm.Aes256Gcm, 32, ivGenerator),
            [EncryptionAlgorithm.Aes128Gcm]:        new AesGcmDriver(EncryptionAlgorithm.Aes128Gcm, 16, ivGenerator),
            [EncryptionAlgorithm.ChaCha20Poly1305]: new ChaCha20Poly1305Driver(ivGenerator),
            [EncryptionAlgorithm.Aes256Cbc]:        new AesCbcHmacDriver(encryptionConfig.drivers["aes-256-cbc"]),
        };

        // Validate that `encryption.default` actually maps to a
        // registered driver. With all four drivers now registered
        // unconditionally this is a low-probability branch, but
        // userland subclassing the framework module to drop a
        // driver would surface here — fail loud at boot, not later.
        if (drivers[encryptionConfig.default] === undefined)
        {
            throw new EncryptionConfigInvalidError(
                "encryption.default",
                `'${encryptionConfig.default}' has no registered driver. Available drivers: ${Object.keys(drivers).join(", ")}.`
            );
        }

        const keyManager = new KeyManager(currentKey, previousKeys);
        const manager = new EncryptionManager(encryptionConfig, drivers, keyManager);

        // Publish on the global accessor first so any subsequent
        // module's register / boot hook can call Lockbox.* without
        // a container round-trip.
        setGlobalEncryptionManager(manager);

        // The container only uses EncryptionManager as a lookup
        // token; we hand it the already-built instance and it
        // never calls `new EncryptionManager(...)` itself. The
        // `as unknown as ServiceConstructor<EncryptionManager>`
        // cast bridges the strict variance on the constructor
        // signature — same trick HashingFrameworkModule uses.
        container.registerFrameworkSingleton(
            EncryptionManager as unknown as ServiceConstructor<EncryptionManager>,
            manager,
            "EncryptionManager"
        );

        log().channel("Encryption").info(
            `Encryption booted: default=${encryptionConfig.default}, current-kid=${currentKey.kid}, ` +
            `previous-keys=${previousKeys.length}`
        );
    }

    public override boot(_container: ServiceContainer): void
    {
        // No post-config work required. The boot hook is declared
        // here per the always-declare-boot() convention so a
        // future contributor has an obvious place to land eager
        // post-config setup if one surfaces.
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // No teardown required — nothing held to release.
    }
}
