/**
 * The password-hashing algorithms supported by the Hashing module's driver
 * registry. Userland selects one via `config('hashing.default')` and the
 * matching driver is constructed at framework boot.
 *
 * Argon2id is the recommended default — it won the Password Hashing
 * Competition and is what `Bun.password.hash()` produces by default. The
 * other three are supported for migration paths (bcrypt) and regulated
 * environments (scrypt, PBKDF2) where a specific algorithm is mandated.
 *
 * The `as const` + derived-union pattern (matching `HttpMethod`) means
 * both styles type-check at every call site:
 *
 *   Hash.driver(HashAlgorithm.Bcrypt).make(input);  // enum-style
 *   Hash.driver("bcrypt").make(input);              // string-literal
 */
export const HashAlgorithm = {
    Argon2id: "argon2id",
    Bcrypt:   "bcrypt",
    Scrypt:   "scrypt",
    Pbkdf2:   "pbkdf2",
} as const;

export type HashAlgorithm = typeof HashAlgorithm[keyof typeof HashAlgorithm];
