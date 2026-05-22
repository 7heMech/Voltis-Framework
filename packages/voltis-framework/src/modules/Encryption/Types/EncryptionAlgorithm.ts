/**
 * Cipher algorithms supported by Voltis encryption.
 *
 * Three tiers:
 *
 *   - **AES-256-GCM** (default)        — the recommended choice. 256-bit
 *     key, 96-bit IV, 128-bit auth tag. Hardware-accelerated on every
 *     modern x86_64 / arm64 CPU.
 *   - **AES-128-GCM**                  — shorter key, measurably faster
 *     where AES-NI is the bottleneck. Equivalent security margin for
 *     non-secret-tier data.
 *   - **ChaCha20-Poly1305**            — alternative AEAD without
 *     reliance on AES hardware acceleration. Useful on mobile-facing
 *     APIs or environments where AES hardware support is uncertain.
 *   - **AES-256-CBC** (legacy)         — encrypt-then-MAC with explicit
 *     HMAC. Provided only for interop with older systems and
 *     pre-existing CBC-encrypted data; no new design should reach for
 *     it.
 *
 * String values match `node:crypto.getCiphers()` exactly so the same
 * string drives both the driver registry lookup and the underlying
 * `createCipheriv` call. Single source of truth.
 */
export const EncryptionAlgorithm = {
    Aes256Gcm:        "aes-256-gcm",
    Aes128Gcm:        "aes-128-gcm",
    ChaCha20Poly1305: "chacha20-poly1305",
    Aes256Cbc:        "aes-256-cbc",
} as const;

export type EncryptionAlgorithm = typeof EncryptionAlgorithm[keyof typeof EncryptionAlgorithm];
