/**
 * Cipher algorithms supported by Voltis encryption.
 *
 * Three tiers:
 *
 *   - **AES-256-GCM** (default)        — the recommended choice. 256-bit
 *     key, 96-bit IV, 128-bit auth tag. Hardware-accelerated on every
 *     modern x86_64 / arm64 CPU via `node:crypto`.
 *   - **AES-128-GCM**                  — shorter key, measurably faster
 *     where AES-NI is the bottleneck. Equivalent security margin for
 *     non-secret-tier data. Also via `node:crypto`.
 *   - **ChaCha20-Poly1305**            — alternative AEAD without
 *     reliance on AES hardware acceleration. Backed by
 *     `@noble/ciphers` (pure-JS) so it works identically across
 *     every runtime — no probe, no graceful-degrade path. The
 *     performance penalty of pure-JS versus native is minimal here
 *     because ChaCha20 was designed for fast software
 *     implementation; native is only meaningfully faster for AES.
 *   - **AES-256-CBC** (legacy)         — encrypt-then-MAC with explicit
 *     HMAC. Provided only for interop with older systems and
 *     pre-existing CBC-encrypted data; no new design should reach for
 *     it. Via `node:crypto`.
 *
 * String values match `node:crypto.getCiphers()` exactly (where the
 * cipher exists there) so the same string drives both the driver
 * registry lookup and the underlying `createCipheriv` call where
 * applicable. Single source of truth.
 */
export const EncryptionAlgorithm = {
    Aes256Gcm:        "aes-256-gcm",
    Aes128Gcm:        "aes-128-gcm",
    ChaCha20Poly1305: "chacha20-poly1305",
    Aes256Cbc:        "aes-256-cbc",
} as const;

export type EncryptionAlgorithm = typeof EncryptionAlgorithm[keyof typeof EncryptionAlgorithm];
