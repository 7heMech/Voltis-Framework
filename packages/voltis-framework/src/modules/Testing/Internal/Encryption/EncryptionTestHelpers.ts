import { AesCbcHmacDriver } from "#voltis/modules/Encryption/Drivers/AesCbcHmacDriver";
import { AesGcmDriver } from "#voltis/modules/Encryption/Drivers/AesGcmDriver";
import { ChaCha20Poly1305Driver } from "#voltis/modules/Encryption/Drivers/ChaCha20Poly1305Driver";
import type { EncryptionDriver } from "#voltis/modules/Encryption/Drivers/EncryptionDriver";
import { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { IvGenerator } from "#voltis/modules/Encryption/Internal/IvGenerator";
import { KeyManager } from "#voltis/modules/Encryption/KeyManager";
import type { AesCbcHmacConfig, EncryptionConfigShape } from "#voltis/modules/Encryption/Config/EncryptionConfig";
import { CbcHmacAlgorithm } from "#voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";
import type { KeyMaterial } from "#voltis/modules/Encryption/Types/KeyMaterial";
import { TEST_APP_KEY } from "#voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";

/**
 * Per-construction overrides for {@link makeEncryptionManager}.
 *
 * Every field is optional — pass only the keys a test needs to
 * vary. The defaults produce a manager equivalent to a fresh
 * userland app's boot output, minus the framework boot machinery
 * (config tree, container, framework-module sequencing).
 */
export type MakeEncryptionManagerOverrides = {
    /**
     * Raw APP_KEY value (with the mandatory `base64:` prefix).
     * Defaults to {@link TEST_APP_KEY}.
     */
    readonly appKey?: string;

    /**
     * Raw APP_PREVIOUS_KEYS list — comma-separated `base64:...`
     * entries. Defaults to an empty list. Pass a list of base64-
     * prefixed keys to exercise key-rotation paths.
     */
    readonly previousKeys?: readonly string[];

    /**
     * Override the configured default cipher. Defaults to
     * `aes-256-gcm`.
     */
    readonly defaultAlgorithm?: EncryptionAlgorithm;

    /**
     * Override the CBC HMAC algorithm. Defaults to `sha256`.
     */
    readonly cbcHmac?: CbcHmacAlgorithm;

    /**
     * Force-skip the ChaCha20-Poly1305 driver registration.
     * With the v1 driver backed by `@noble/ciphers`, ChaCha works
     * unconditionally, so the framework module always registers
     * it; this override exists only for tests that need to assert
     * the "missing-driver" failure modes (e.g.
     * `UnsupportedAlgorithmError` when an encrypted payload's
     * `alg` references a driver that was deliberately dropped).
     * Defaults to `false`.
     */
    readonly skipChaChaDriver?: boolean;
};

/**
 * Build a real, fully-wired `EncryptionManager` for in-test use —
 * no `Application.boot()`, no global config tree, no container.
 *
 * Every collaborator the manager needs is constructed here:
 * `KeyManager` (with the parsed APP_KEY + APP_PREVIOUS_KEYS),
 * `IvGenerator` (one instance shared across AEAD drivers, as in
 * production), and all four driver instances. ChaCha20-Poly1305
 * is registered unconditionally (its v1 driver is backed by
 * `@noble/ciphers` and is runtime-agnostic) unless the explicit
 * `skipChaChaDriver` override is passed.
 *
 * Each call produces an independent manager — fresh IV counter,
 * fresh derived-key cache, no global state. Tests that need a
 * fresh manager per case should call this in `beforeEach`; tests
 * that exercise rotation across multiple managers can call it
 * twice with different APP_KEY values.
 *
 * **Why this lives in `Testing/Internal/Encryption/`**: every
 * Encryption test file that doesn't go through framework boot
 * will need an `EncryptionManager` instance. Duplicating the
 * 15-line construction across files would drift; centralising it
 * here matches the `HashingFixtureDefaults` / `LoggingTestHelpers`
 * convention used elsewhere in the framework's test surface.
 */
export function makeEncryptionManager(overrides: MakeEncryptionManagerOverrides = {}): EncryptionManager
{
    const appKey = overrides.appKey ?? TEST_APP_KEY;
    const previousKeyList = overrides.previousKeys ?? [];
    const defaultAlgorithm = overrides.defaultAlgorithm ?? EncryptionAlgorithm.Aes256Gcm;
    const cbcHmac = overrides.cbcHmac ?? CbcHmacAlgorithm.Sha256;
    const skipChaChaDriver = overrides.skipChaChaDriver ?? false;

    const currentKey: KeyMaterial = KeyManager.parseAppKey(appKey);
    const previousKeyMaterials: KeyMaterial[] = previousKeyList.map((entry) => KeyManager.parseAppKey(entry));
    const keyManager = new KeyManager(currentKey, previousKeyMaterials);

    const ivGenerator = new IvGenerator();
    const cbcConfig: AesCbcHmacConfig = { hmac: cbcHmac };

    const drivers: Partial<Record<EncryptionAlgorithm, EncryptionDriver>> = {
        [EncryptionAlgorithm.Aes256Gcm]: new AesGcmDriver(EncryptionAlgorithm.Aes256Gcm, 32, ivGenerator),
        [EncryptionAlgorithm.Aes128Gcm]: new AesGcmDriver(EncryptionAlgorithm.Aes128Gcm, 16, ivGenerator),
        [EncryptionAlgorithm.Aes256Cbc]: new AesCbcHmacDriver(cbcConfig),
    };
    if (skipChaChaDriver === false)
    {
        drivers[EncryptionAlgorithm.ChaCha20Poly1305] = new ChaCha20Poly1305Driver(ivGenerator);
    }

    const config: EncryptionConfigShape = {
        default: defaultAlgorithm,
        drivers: { "aes-256-cbc": cbcConfig },
    };

    return new EncryptionManager(config, drivers, keyManager);
}
