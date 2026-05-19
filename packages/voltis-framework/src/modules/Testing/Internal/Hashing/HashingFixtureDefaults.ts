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
 * Mirrors the canonical defaults shipped to userland by
 * `packages/create-voltis/template/config/hashing.ts`. Fixtures
 * that genuinely need to vary hashing config (rare — typically
 * just the hashing test suites themselves) should write their own
 * `config/hashing.ts` instead of importing this one.
 *
 * Memory cost is deliberately lower than the production default
 * here (16 MiB vs 64 MiB) so the boot path is faster on
 * developer machines and CI; no fixture in this set actually calls
 * `Hash.make`, so the parameters never affect anything observable.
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
        keyLength: 32,
    },
    pbkdf2: {
        iterations: 1000,
        keyLength: 32,
        digest: "sha256",
    },
    legacyWarnings: false,
};
