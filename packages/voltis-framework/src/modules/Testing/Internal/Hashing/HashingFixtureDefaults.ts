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
 * This payload deliberately uses **weaker work-factor parameters**
 * than the userland template defaults, so that any future fixture
 * that ends up calling `Hash.make` / `Hash.verify` stays fast on
 * developer machines and CI. Today none of the fixtures in this set
 * exercise the parameters: `HashingFrameworkModule.boot()` short-
 * circuits when `argon2id.calibrate.enabled === false` (which it is
 * here), and no fixture calls `Hash.make`. The weaker values are
 * therefore **forward-looking, not load-bearing** — they cost
 * nothing today, but a test added tomorrow that wants to round-trip
 * a real password won't pay 200ms of Argon2id work per call.
 *
 * Every other field below tracks the template verbatim. The full
 * list of divergences (kept here so the reasoning survives even when
 * the values drift apart over time):
 *
 * | Field                         | Template       | Fixture | Why                                              |
 * | ----------------------------- | -------------- | ------- | ------------------------------------------------ |
 * | `argon2id.memoryCost` (KiB)   | 65536 (64MiB)  | 16384   | Reduce per-hash memory pressure in tests         |
 * | `argon2id.timeCost`           | 3              | 2       | Fewer Argon2id passes per hash                   |
 * | `bcrypt.rounds`               | 12             | 4       | bcrypt's lowest legal cost — fast test hashes    |
 * | `scrypt.cost` (`N`)           | 16384          | 1024    | Lower scrypt CPU/memory cost for tests           |
 * | `pbkdf2.iterations`           | 210_000        | 1000    | OWASP recommendation is for production; tests don't need it |
 * | `pbkdf2.digest`               | `"sha512"`     | `"sha256"` | Fixture pairs sha256 with low iterations so tests stay fast; switching to sha512 here would not affect boot but breaks the matched-pairing convention |
 * | `legacyWarnings`              | env / `true`   | `false` | Tests exercise `Hasher.md5` / `sha1` — silence the per-process warning so suite output stays clean |
 *
 * Fields NOT listed above (including `scrypt.keyLength: 64`,
 * `pbkdf2.keyLength: 32`, and the `default` algorithm) match the
 * template exactly. When the template defaults change, update both
 * files together unless
 * there's a fixture-specific reason not to — and if there is, add a
 * row to the table above so the next maintainer reading this knows
 * the divergence is intentional.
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
        rounds: 4,
    },
    scrypt: {
        cost: 1024,
        blockSize: 8,
        parallelisation: 1,
        keyLength: 64,
    },
    pbkdf2: {
        iterations: 1000,
        keyLength: 32,
        digest: "sha256",
    },
    legacyWarnings: false,
};
