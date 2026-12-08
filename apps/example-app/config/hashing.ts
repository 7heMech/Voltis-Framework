import { env } from 'voltis/config';
import { HashAlgorithm, type HashingConfigShape } from 'voltis/hashing';

/**
 * The defaults below mirror env.schema.ts so `hashingConfig` is always
 * fully typed even when the matching env var is absent. The schema
 * remains the source of truth — change defaults there first and keep
 * these in sync.
 */
export const hashingConfig: HashingConfigShape = {
    /**
     * The driver new hashes are produced with. Argon2id is the
     * recommended default; the other three exist for migration paths
     * and compliance regimes. Switching this value affects every new
     * `Hash.make` from boot onwards — existing hashes in the DB
     * continue to verify against their stored algorithm, and
     * `Hash.needsRehash` flags them for upgrade on next login.
     */
    default: env<HashAlgorithm>('APP_HASH_DRIVER', HashAlgorithm.Argon2id),

    /**
     * Application-wide pepper applied via HMAC-SHA512 to every
     * password before any driver sees it. Must be stored OUTSIDE the
     * database (env var, KMS, vault) — its whole purpose is to remain
     * unknown to an attacker who has compromised the DB.
     *
     * STRONGLY RECOMMENDED in production. Generate a 32+ character
     * random value once and pin it for the application's lifetime:
     * rotating the pepper invalidates every existing password hash
     * (deliberately — that's the cost of the defence layer).
     *
     * An empty string disables peppering. Leaving it unset (no env
     * var, no default override) is equivalent to disabled.
     */
    pepper: env<string>('APP_HASH_PEPPER', ''),

    /**
     * true rewrites every password into one Unicode form (NFKC) before
     * it is hashed or checked, so a password typed on two devices is one
     * password: an é sent as one character or as e with an accent, a
     * full-width letter or a plain one. Nothing is removed from a
     * password, and plain ASCII text is left as it is.
     *
     * false hashes and checks every password exactly as it was typed.
     * Leave this on unless every password in the app must be handled
     * that way. To check one hash another system made from a password
     * it did not normalise, pass { normalise: false } to Hash.verify()
     * for that call instead.
     */
    normalisePasswords: true,

    argon2id: {
        /**
         * Memory cost in KiB. OWASP minimum is 19456 (19 MiB); 65536
         * (64 MiB) is the stronger baseline shipped here. Higher
         * values resist GPU/ASIC attacks proportionally.
         */
        memoryCost: 65536,

        /**
         * Time cost (iterations). Default 3; combined with
         * `memoryCost` this is the primary work-factor setting.
         */
        timeCost: 3,

        /**
         * Parallelism (`p`) is deliberately not exposed here —
         * `Bun.password.hash` does not surface the option and
         * libsodium fixes it at 1, so any user-configurable value
         * would ship inert. The driver pins it internally and
         * `inspect()` still reports the real `p` from the stored
         * PHC string. The field will be reintroduced when Bun
         * exposes the option; see Argon2idDriver class JSDoc.
         */

        /**
         * Optional per-host calibration. When `enabled`, the framework
         * benchmarks Argon2id at boot and replaces `memoryCost` /
         * `timeCost` above with values that hit `targetMs` ± 15%
         * within `maxMemoryMb`. Default off — the static defaults are
         * OWASP-aligned and produce deterministic boots.
         */
        calibrate: {
            enabled: env<boolean>('APP_HASH_CALIBRATE', false),
            targetMs: 200,
            maxMemoryMb: 64,
        },
    },

    bcrypt: {
        /**
         * Cost (rounds). Default 12 — each +1 doubles work. Above 15
         * is impractical in interactive paths; below 10 is insecure
         * on modern hardware.
         */
        rounds: 12,
    },

    scrypt: {
        /**
         * CPU/memory cost parameter (`N` in RFC 7914). Must be a power
         * of two. Default 16384 (2^14) is the RFC's interactive
         * password-hashing baseline.
         */
        cost: 16384,

        // Block size parameter (`r`). Default 8.
        blockSize: 8,

        // Parallelisation parameter (`p`). Default 1.
        parallelisation: 1,

        // Derived key length in bytes. Default 64.
        keyLength: 64,
    },

    pbkdf2: {
        /**
         * Iteration count. Default 210000 — OWASP 2023 recommendation
         * for the PBKDF2-HMAC-SHA512 tuple below. Use 600_000 if you
         * override `digest` back to 'sha256'; the two pairings target
         * roughly the same per-hash duration.
         */
        iterations: 210_000,

        // Derived key length in bytes. Default 32.
        keyLength: 32,

        /**
         * Inner HMAC primitive. Constrained to the SHA-2 family.
         * SHA-512 is the framework default for consistency with the
         * pepper layer + Hasher.hmac default — operational choice
         * (~1.3–1.6× faster on a 64-bit runtime, compliance optics),
         * not a security upgrade over SHA-256 for this use case.
         */
        digest: 'sha512',
    },

    /**
     * Controls whether `Hasher.md5` / `Hasher.sha1` (and HMAC with
     * those algorithms) emit a one-shot console warning the first
     * time they are used per process. Disable only when you've
     * audited the call sites and confirmed they are legitimate
     * non-cryptographic uses (file checksums, ETags, git-style
     * content addressing).
     */
    legacyWarnings: env<boolean>('APP_HASH_LEGACY_WARN', true),
};
