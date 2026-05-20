import type { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { Pbkdf2Digest } from "@voltis/modules/Hashing/Types/Pbkdf2Digest";

/**
 * The parsed shape of a password hash produced by this module — what
 * `Hash.inspect(storedHash)` returns inside a `Result.ok(...)`.
 *
 * Encoded as a discriminated union on `algorithm` so TypeScript narrows
 * the parameter set automatically once the algorithm has been checked:
 *
 *   const result = Hash.inspect(storedHash);
 *   if (result.ok && result.value.algorithm === "argon2id")
 *   {
 *       console.log(result.value.memoryCost); // typed as number
 *   }
 *
 * Salt + the raw digest are deliberately omitted from this surface —
 * exposing them in userland is a footgun (developers should never need
 * to recompute a hash by hand), and the canonical equality path is
 * always `Hash.verify(plaintext, storedHash)`.
 */
export type HashInfo =
    | Argon2idHashInfo
    | BcryptHashInfo
    | ScryptHashInfo
    | Pbkdf2HashInfo;

export type Argon2idHashInfo = {
    readonly algorithm: typeof HashAlgorithm.Argon2id;
    readonly version: number;
    readonly memoryCost: number;
    readonly timeCost: number;
    readonly parallelisation: number;
};

export type BcryptHashInfo = {
    readonly algorithm: typeof HashAlgorithm.Bcrypt;
    readonly version: string;
    readonly cost: number;
};

export type ScryptHashInfo = {
    readonly algorithm: typeof HashAlgorithm.Scrypt;
    readonly cost: number;
    readonly blockSize: number;
    readonly parallelisation: number;
    readonly keyLength: number;
};

export type Pbkdf2HashInfo = {
    readonly algorithm: typeof HashAlgorithm.Pbkdf2;
    readonly iterations: number;
    readonly keyLength: number;
    // The inner digest is constrained at every upstream layer — config,
    // driver, parser regex — but used to widen back to `string` here.
    // Pin the same union as the rest of the module so an exhaustive
    // `switch (info.digest)` narrows correctly without a cast.
    readonly digest: Pbkdf2Digest;
};
