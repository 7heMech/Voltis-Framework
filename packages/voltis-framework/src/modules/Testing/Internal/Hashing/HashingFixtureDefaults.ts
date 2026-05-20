import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { HashingConfigShape } from "@voltis/modules/Hashing/Config/HashingConfig";

/**
 * Canonical `hashing.*` config payload for framework test fixtures.
 *
 * `HashingFrameworkModule.register()` requires the full `hashing.*`
 * sub-tree to be present in the global config tree — any fixture
 * that drives `Application.boot()` end-to-end must therefore ship
 * a `config/hashing.ts` file. Most fixtures do not exercise hashing
 * behaviour at all; they just need the keys present so the boot
 * check passes.
 *
 * Re-export this from each fixture's `config/hashing.ts`:
 *
 * ```ts
 * export { hashingConfig } from "@voltis/modules/Testing/Internal/Hashing/HashingFixtureDefaults";
 * ```
 *
 * Fixtures that genuinely need to vary hashing config (rare —
 * typically just the hashing test suites themselves) should write
 * their own `config/hashing.ts` instead of importing this one.
 *
 * ## Divergences from `packages/create-voltis/template/config/hashing.ts`
 *
 * Only the **Argon2id work-factor** and **legacy-warnings flag**
 * diverge from the template — the Argon2id values stay weaker than
 * production because Argon2id has no boot-time minimum enforcement
 * (its security floor is enforced inside the `Calibrator` only, and
 * fixtures keep calibration disabled), and the legacy-warnings flag
 * is forced off so test output stays quiet when MD5/SHA-1 paths run.
 *
 * Every other field — bcrypt, scrypt, PBKDF2 — matches the template
 * verbatim and therefore satisfies the framework's
 * `MinimumWorkFactorEnforcer` floors. These used to be weaker for
 * "fast test hashes," but enforcement now refuses to construct any
 * driver below the OWASP / RFC minimums, and no fixture in this set
 * actually calls `Hash.make` against bcrypt / scrypt / PBKDF2
 * anyway (the per-hash cost was speculative). Bumping these to meet
 * minimums costs nothing at boot.
 *
 * Full list of remaining divergences (kept here so the reasoning
 * survives even when the values drift apart over time):
 *
 * | Field                         | Template       | Fixture | Why                                              |
 * | ----------------------------- | -------------- | ------- | ------------------------------------------------ |
 * | `argon2id.memoryCost` (KiB)   | 65536 (64MiB)  | 16384   | Reduce per-hash memory pressure in tests. No boot-time enforcement on this field (Argon2id minimums are checked inside `Calibrator`). |
 * | `argon2id.timeCost`           | 3              | 2       | Fewer Argon2id passes per hash. Same caveat as memoryCost. |
 * | `legacyWarnings`              | env / `true`   | `false` | Tests exercise `Hasher.md5` / `sha1` — silence the per-process warning so suite output stays clean. |
 *
 * Fields NOT listed above (including `bcrypt.rounds`, `scrypt.cost`,
 * `pbkdf2.iterations`, `pbkdf2.digest`, `scrypt.keyLength: 64`,
 * `pbkdf2.keyLength: 32`, and the `default` algorithm) match the
 * template exactly. When the template defaults change, update both
 * files together unless there's a fixture-specific reason not to —
 * and if there is, add a row to the table above so the next
 * maintainer reading this knows the divergence is intentional.
 */
export const hashingConfig: HashingConfigShape = {
    default: HashAlgorithm.Argon2id,
    pepper: "",
    argon2id: {
        memoryCost: 16384,
        timeCost: 2,
        calibrate: {
            enabled: false,
            targetMs: 200,
            maxMemoryMb: 64,
        },
    },
    bcrypt: {
        rounds: 10,
    },
    scrypt: {
        cost: 16384,
        blockSize: 8,
        parallelisation: 1,
        keyLength: 64,
    },
    pbkdf2: {
        iterations: 210_000,
        keyLength: 32,
        digest: "sha512",
    },
    legacyWarnings: false,
};
