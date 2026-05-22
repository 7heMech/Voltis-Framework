import type { CbcHmacAlgorithm } from "@voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import type { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Per-driver tuning options for `aes-256-cbc`. The only currently-
 * tunable v1 setting is the HMAC algorithm used for the
 * encrypt-then-MAC verification step; the chosen value is embedded
 * in each CBC payload as `mac_alg`, so rotating this setting
 * affects only new encryptions and never breaks existing data.
 */
export type AesCbcHmacConfig = {
    readonly hmac: CbcHmacAlgorithm;
};

/**
 * Shape of `config/encryption.ts` once merged into the global config
 * tree under the `encryption.*` namespace.
 *
 * Only `aes-256-cbc` appears under `drivers` in v1 because it is the
 * only cipher with user-facing tunables. The three AEAD drivers
 * (`aes-256-gcm`, `aes-128-gcm`, `chacha20-poly1305`) have no v1
 * tunables — their 16-byte auth tag matches NIST SP 800-38D's
 * recommended setting and is hardcoded. Future per-driver settings
 * can be added here as optional entries (`'aes-256-gcm'?: AesGcmConfig`)
 * without restructuring or breaking existing payloads — the
 * payload-derived auth-tag length rule on decrypt makes the format
 * future-proof.
 */
export type EncryptionConfigShape = {
    readonly default: EncryptionAlgorithm;
    readonly drivers: {
        readonly "aes-256-cbc": AesCbcHmacConfig;
    };
};
