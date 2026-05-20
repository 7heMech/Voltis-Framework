/**
 * General-purpose digest algorithms exposed by `Hasher`. These are
 * **fast, deterministic, integrity-oriented** hashes — distinct from the
 * slow, work-factor-bearing `HashAlgorithm` family used for password
 * hashing.
 *
 * The set is intentionally narrow:
 *
 *   - SHA-256 / SHA-384 / SHA-512  — the standard secure digesters.
 *     SHA-256 is the canonical default for tokens, ETags, and integrity
 *     checks; SHA-384 is the SHA-2 size used by TLS / SRI; SHA-512 is
 *     the higher-margin alternative on 64-bit hosts.
 *   - BLAKE2b (256 / 512 bit)      — modern, fast, secure; cheaper than
 *     SHA-2 on most hardware and exposed natively by `Bun.CryptoHasher`.
 *   - BLAKE3                       — the modern fast hash. Routed
 *     through `@noble/hashes` until Bun ships native support; the
 *     external dep is isolated to one call site in `Hasher.blake3`.
 *   - MD5 / SHA-1                  — legacy only. Surfaced for git
 *     compatibility, ETag generation against older systems, and similar
 *     non-cryptographic checksum uses. Both emit a one-shot console
 *     warning when used (controlled by `hashing.legacyWarnings`); they
 *     must never be used for password, token, or signature work.
 */
export const DigestAlgorithm = {
    Sha256:     "sha256",
    Sha384:     "sha384",
    Sha512:     "sha512",
    Blake2b256: "blake2b256",
    Blake2b512: "blake2b512",
    Blake3:     "blake3",
    Md5:        "md5",
    Sha1:       "sha1",
} as const;

export type DigestAlgorithm = typeof DigestAlgorithm[keyof typeof DigestAlgorithm];
