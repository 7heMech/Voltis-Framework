/**
 * The inner HMAC digests this module accepts for PBKDF2. SHA-1 and
 * MD5 are deliberately excluded — modern PBKDF2 deployments mandate
 * SHA-2 minimum (the PHC parser rejects them, the driver refuses to
 * produce them, and userland `config/hashing.ts` won't type-check
 * with anything else here).
 *
 * Defined as an `as const` object + derived union so a single import
 * binds both the enum-style accessor and the type annotation — the
 * same shape as `HashAlgorithm`, `DigestAlgorithm`, and
 * `DigestEncoding`. Both call styles type-check:
 *
 *   pbkdf2: { ..., digest: Pbkdf2Digest.Sha256 }   // enum-style
 *   pbkdf2: { ..., digest: "sha256" }              // string literal
 *
 * This is the single source of truth: `Pbkdf2Config.digest`,
 * `Pbkdf2Driver.digest`, `Pbkdf2Parsed.digest`, `Pbkdf2HashInfo.digest`,
 * and the parser's cast site all reference this type. Adding or
 * removing a supported digest is a single-line change here that
 * propagates through compilation.
 */
export const Pbkdf2Digest = {
    Sha256: "sha256",
    Sha384: "sha384",
    Sha512: "sha512",
} as const;

export type Pbkdf2Digest = typeof Pbkdf2Digest[keyof typeof Pbkdf2Digest];
