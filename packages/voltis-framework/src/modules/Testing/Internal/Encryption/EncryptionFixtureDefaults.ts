import { CbcHmacAlgorithm } from "@voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";
import type { EncryptionConfigShape } from "@voltis/modules/Encryption/Config/EncryptionConfig";

/**
 * Canonical test APP_KEY shared across every Encryption-touching
 * fixture and test in the framework. Deterministic across runs so
 * HKDF derivations and kid fingerprints are reproducible.
 *
 * Re-use this value rather than minting fresh keys per fixture:
 * snapshots and golden tokens that may emerge later in the suite
 * depend on a stable APP_KEY for the kid to match.
 *
 * The bytes were generated once with
 * `crypto.randomBytes(32).toString("base64")` and pinned. They are
 * not used in any production code path — the value lives in
 * gitignored `.env` files for real apps.
 */
export const TEST_APP_KEY: string = "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=";

/**
 * Canonical `encryption.*` config payload for framework test
 * fixtures.
 *
 * `EncryptionFrameworkModule.register()` requires the full
 * `encryption.*` sub-tree to be present in the global config tree
 * — any fixture that drives `Application.boot()` end-to-end must
 * therefore ship a `config/encryption.ts` file. Most fixtures do
 * not exercise encryption behaviour at all; they just need the
 * keys present so the boot check passes.
 *
 * Re-export this from each fixture's `config/encryption.ts`:
 *
 * ```ts
 * export { encryptionConfig } from "@voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
 * ```
 *
 * Fixtures that genuinely need to vary encryption config (rare —
 * typically just the encryption test suites themselves) should
 * write their own `config/encryption.ts` instead of importing this
 * one.
 *
 * ## Divergences from `packages/create-voltis/template/config/encryption.ts`
 *
 * None. The defaults are the same as the template: AES-256-GCM as
 * the default cipher and HMAC-SHA256 for the legacy CBC driver.
 * Fixtures inherit the same posture as a fresh userland app.
 */
export const encryptionConfig: EncryptionConfigShape = {
    default: EncryptionAlgorithm.Aes256Gcm,
    drivers: {
        "aes-256-cbc": {
            hmac: CbcHmacAlgorithm.Sha256,
        },
    },
};
