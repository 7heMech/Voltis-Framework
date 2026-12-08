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
     * recommended default; bcrypt / scrypt / pbkdf2 exist for
     * migration paths and compliance regimes. Switching this affects
     * every new `Hash.make` from boot onwards — existing hashes
     * continue to verify against their stored algorithm, and
     * `Hash.needsRehash` flags them for upgrade on next login.
     */
    default: env<HashAlgorithm>('APP_HASH_DRIVER', HashAlgorithm.Argon2id),

    /**
     * Application-wide pepper applied via HMAC-SHA512 to every
     * password before any driver sees it. Must be stored OUTSIDE the
     * database (env var, KMS, vault).
     *
     * STRONGLY RECOMMENDED in production. Generate a 32+ character
     * random value once and pin it for the application's lifetime —
     * rotating the pepper invalidates every existing password hash
     * (deliberately; that's the cost of the defence layer).
     *
     * An empty string disables peppering.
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
         * Memory cost in KiB. OWASP minimum is 19456 (19 MiB); the
         * 65536 (64 MiB) baseline shipped here is the stronger
         * default for modern servers.
         */
        memoryCost: 65536,

        /**
         * Time cost (iterations). Combined with `memoryCost` this is
         * the primary work-factor setting.
         */
        timeCost: 3,

        /**
         * Parallelism (`p`) is intentionally not exposed in config —
         * Bun's password API does not surface the option and pins it
         * at 1 internally. The driver will be re-wired when Bun
         * exposes the option.
         */

        /**
         * Optional per-host calibration. When enabled, the framework
         * benchmarks Argon2id at boot and replaces the static
         * `memoryCost` / `timeCost` above with values that hit
         * `targetMs` ± 15% within `maxMemoryMb`.
         */
        calibrate: {
            enabled: env<boolean>('APP_HASH_CALIBRATE', false),
            targetMs: 200,
            maxMemoryMb: 64,
        },
    },

    bcrypt: {
        // Cost (rounds). Each +1 doubles work.
        rounds: 12,
    },

    scrypt: {
        /**
         * CPU/memory cost parameter `N` from RFC 7914. Must be a
         * power of two.
         */
        cost: 16384,
        blockSize: 8,
        parallelisation: 1,
        keyLength: 64,
    },

    pbkdf2: {
        /**
         * Iterations. 210_000 is the OWASP 2023 recommendation for
         * the PBKDF2-HMAC-SHA512 tuple below. Use 600_000 if you
         * override `digest` back to 'sha256' — the two pairings
         * target roughly the same per-hash duration.
         */
        iterations: 210_000,
        keyLength: 32,
        /**
         * SHA-512 is the framework default — operational choice
         * (faster on 64-bit, audit-friendly), not a security upgrade
         * over SHA-256. See docs/hashing/drivers.md.
         */
        digest: 'sha512',
    },

    /**
     * Whether `Hasher.md5` / `Hasher.sha1` and HMAC with those algos
     * emit a one-shot warning per process. Leave on unless you've
     * audited the call sites and confirmed they are legitimate
     * non-cryptographic uses.
     */
    legacyWarnings: env<boolean>('APP_HASH_LEGACY_WARN', true),
};
