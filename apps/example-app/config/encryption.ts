import { env } from 'voltis/config';
import { EncryptionAlgorithm, type EncryptionConfigShape } from 'voltis/encryption';

/**
 * The defaults below mirror env.schema.ts so `encryptionConfig` is always
 * fully typed even when a variable is missing from .env. The schema remains
 * the source of truth — change defaults there first and keep these in sync.
 */
export const encryptionConfig: EncryptionConfigShape = {

    /**
     * Default cipher for new encryptions. AES-256-GCM is recommended for
     * every new design — AEAD with hardware acceleration on every modern
     * CPU. Old payloads keep decrypting under their original algorithm
     * regardless of what this is changed to.
     */
    default: env<EncryptionAlgorithm>('APP_CIPHER', EncryptionAlgorithm.Aes256Gcm),

    drivers: {
        
        /**
         * HMAC algorithm for AES-256-CBC's encrypt-then-MAC verification.
         * The chosen value is embedded into each CBC payload's `mac_alg`
         * envelope field, so rotating it only affects new encryptions —
         * existing CBC data keeps verifying with its embedded algorithm.
         * CBC itself is legacy-tier: prefer AES-256-GCM unless interop
         * with older systems requires CBC.
         */
        'aes-256-cbc': {
            hmac: 'sha256',
        },
    },
};
