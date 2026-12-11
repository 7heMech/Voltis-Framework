import type { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import type { Pbkdf2Digest } from "#voltis/modules/Hashing/Types/Pbkdf2Digest";

/**
 * Type definitions for `config/hashing.ts` in userland. The whole tree
 * is read by `HashingFrameworkModule` at framework boot and consumed
 * by the per-driver constructors.
 *
 * The shape is deliberately flat per driver — every parameter that
 * affects the security of the produced hash is visible in one place,
 * not buried inside a nested options object. This makes config diffs
 * meaningful (`memoryCost: 65536 -> 131072` is a security-relevant
 * change that should appear in a PR review).
 */
export type HashingConfigShape = {
    /**
     * The driver used by `Hash.make(...)` when no explicit driver name
     * is supplied. Switching this affects every newly-produced hash
     * for the lifetime of the process; existing hashes in the database
     * continue to verify against their original algorithm via the
     * driver matched on the PHC prefix.
     */
    readonly default: HashAlgorithm;

    /**
     * Application-wide secret applied via HMAC-SHA512 to every
     * password before the driver sees it: `prepared = HMAC(pepper, password)`.
     * An empty string disables peppering. The value must be stored
     * outside the database (env var, KMS, vault) — its whole purpose
     * is to remain unknown to an attacker who has compromised the DB.
     *
     * Rotating the pepper invalidates every existing password hash
     * (intentionally — this is the cost of the defence layer).
     */
    readonly pepper: string;

    /**
     * Whether a password is normalised to Unicode NFKC before it is
     * hashed or checked, so that one password typed in two Unicode
     * forms (an `é` as one code point or as two, a full-width letter
     * or a plain one) is the same password. `true` when left out.
     *
     * `false` hashes and checks every password exactly as it was
     * given. One call decides for itself with the `normalise` option
     * of `Hash.make()` and `Hash.verify()`, whatever this says.
     */
    readonly normalisePasswords?: boolean;

    readonly argon2id: Argon2idConfig;
    readonly bcrypt:   BcryptConfig;
    readonly scrypt:   ScryptConfig;
    readonly pbkdf2:   Pbkdf2Config;

    /**
     * Whether to emit a one-shot `console.warn` the first time a legacy
     * digester (`Hasher.md5`, `Hasher.sha1`, or HMAC with those algos)
     * is called per process. Default `true` in the userland template.
     */
    readonly legacyWarnings: boolean;
};

export type Argon2idConfig = {
    /**
     * Argon2id memory cost in KiB. OWASP minimum is 19 MiB (`19456`);
     * the framework default of `65536` (64 MiB) is a stronger baseline
     * for modern servers. Higher values increase resistance to
     * GPU/ASIC attacks at the cost of per-hash time and memory.
     */
    readonly memoryCost: number;

    /**
     * Argon2id time cost — number of iterations. Default `3`. Combined
     * with `memoryCost`, this is the primary work-factor setting.
     */
    readonly timeCost: number;

    // NOTE: `parallelisation` is intentionally not exposed in this config.
    // `Bun.password.hash` does not surface the Argon2id parallelisation
    // (`p`) parameter — libsodium fixes it at 1 — so every hash this
    // module produces today carries `p=1` regardless of any value a
    // user could set. Hiding the field avoids the footgun where a
    // userland change like `parallelisation: 4` would look meaningful in
    // a PR diff but ship inert. When Bun exposes the parameter, this
    // field will be reintroduced and the driver wired up accordingly
    // — see the internal TODO in `Argon2idDriver.ts`.

    /**
     * Optional auto-calibration. When `enabled`, `HashingFrameworkModule.boot`
     * runs a benchmark against the host on startup and replaces the
     * static `memoryCost` / `timeCost` above with values that hit
     * `targetMs` ± tolerance, subject to `maxMemoryMb`. Default off —
     * the static defaults are the OWASP-aligned baseline and produce
     * deterministic boots.
     */
    readonly calibrate?: CalibrationConfig;
};

export type BcryptConfig = {
    /**
     * bcrypt cost (rounds). Default `12`. Each `+1` doubles work.
     * Above `15` is impractical in interactive paths; below `10` is
     * insecure on modern hardware. bcrypt's 72-byte input truncation
     * is sidestepped by the pepper HMAC step.
     */
    readonly rounds: number;
};

export type ScryptConfig = {
    /**
     * scrypt CPU/memory cost parameter (`N` in the RFC). Must be a
     * power of two. Default `16384` (2^14) — the RFC 7914 baseline
     * for interactive password hashing.
     */
    readonly cost: number;

    /**
     * scrypt block size parameter (`r`). Default `8`. Multiplies memory
     * use together with `cost`.
     */
    readonly blockSize: number;

    /**
     * scrypt parallelisation parameter (`p`). Default `1`. Multiplies
     * CPU cost together with `cost`.
     */
    readonly parallelisation: number;

    /**
     * Length of the derived key in bytes. Default `64`.
     */
    readonly keyLength: number;
};

export type Pbkdf2Config = {
    /**
     * PBKDF2 iteration count. Default `210_000` — OWASP 2023
     * recommendation for the SHA-512 inner-digest tuple. (SHA-256's
     * equivalent recommendation is `600_000`; the two pairings target
     * roughly the same per-hash duration because SHA-512 is the
     * slower primitive per iteration on a 64-bit runtime.)
     */
    readonly iterations: number;

    /**
     * Length of the derived key in bytes. Default `32`.
     */
    readonly keyLength: number;

    /**
     * Inner HMAC hash used by PBKDF2. Constrained to SHA-2 family —
     * the algorithm is already legacy by selection, but the inner hash
     * must remain secure. See `Pbkdf2Digest` for the canonical union.
     */
    readonly digest: Pbkdf2Digest;
};

export type CalibrationConfig = {
    /**
     * Run calibration on framework boot. Default `false`. Setting this
     * to `true` adds ~200ms to startup but produces params tuned to
     * the host's real performance.
     */
    readonly enabled: boolean;

    /**
     * Target time per hash in milliseconds. The calibrator picks
     * `memoryCost` / `timeCost` to hit this value ± 15% tolerance.
     * Default `200`.
     */
    readonly targetMs: number;

    /**
     * Hard ceiling on memory the calibrator is allowed to allocate
     * for a single hash, in mebibytes. Default `64`. The calibrator
     * never overshoots this value even if it cannot reach `targetMs`
     * within the limit — `CalibrationFailedError` is thrown in that
     * case rather than silently producing weak params.
     */
    readonly maxMemoryMb: number;
};
