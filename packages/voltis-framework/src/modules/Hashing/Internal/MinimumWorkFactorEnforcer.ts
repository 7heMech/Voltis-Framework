import { HashingConfigBelowMinimumError } from "@voltis/modules/Hashing/Errors/HashingConfigBelowMinimumError";
import { HashingConfigInvalidError } from "@voltis/modules/Hashing/Errors/HashingConfigInvalidError";
import type { BcryptConfig, Pbkdf2Config, ScryptConfig } from "@voltis/modules/Hashing/Config/HashingConfig";
import type { Pbkdf2Digest } from "@voltis/modules/Hashing/Types/Pbkdf2Digest";

/**
 * Enforces minimum work-factor parameters for the three drivers that
 * accept a numeric "make it stronger" setting — PBKDF2 (iterations,
 * digest-specific), bcrypt (rounds), and scrypt (cost / `N`).
 *
 * Argon2id is deliberately excluded: it has its own per-host
 * calibration loop with an OWASP-aligned 19 MiB floor enforced
 * inside `Calibrator`, and the static-config path's threat surface
 * is narrower (the userland template ships well above any plausible
 * floor and the most realistic misconfig is calibration's
 * `maxMemoryMb`, which `Calibrator` already validates).
 *
 * ## Why enforce at boot rather than at the driver
 *
 * Validation lives here — invoked from `HashingFrameworkModule.register`
 * before any driver is constructed — for the same reasons
 * `HashingConfigMissingError` validation lives there:
 *
 *   - **Fail-fast.** A misconfigured iteration count or rounds value
 *     shouldn't surface as the first hash being weak; it should
 *     surface as a boot error with a clear pointer to the offending
 *     key in `config/hashing.ts`.
 *   - **Single source of truth.** Drivers stay focused on the
 *     algorithm; the framework module owns "what is acceptable
 *     userland config".
 *   - **Constants live together.** PBKDF2 iteration floors,
 *     bcrypt's rounds floor, and scrypt's cost floor all sit in
 *     one file with their OWASP / RFC justification, so a future
 *     update to OWASP's recommended minimums is a one-place change.
 *
 * ## What constitutes a "minimum"
 *
 * Per-driver justification:
 *
 * - **PBKDF2 iterations** — OWASP 2023 recommendation per inner
 *   digest. The pairing matters: SHA-512 needs fewer iterations
 *   than SHA-256 to hit the same target hash duration because each
 *   SHA-512 iteration is more expensive on 64-bit CPUs.
 *
 * - **bcrypt rounds** — `< 10` leaves cracking too cheap on modern
 *   hardware. 10 is the practical industry baseline; 12 is the
 *   framework default; 14+ is where production deployments
 *   typically sit. We enforce 10 as the absolute floor; below this
 *   we refuse to construct the driver.
 *
 * - **scrypt cost (`N`)** — `16384` (2^14) matches RFC 7914 §2's
 *   recommended interactive baseline and the framework's userland
 *   template default. Below this the algorithm's memory-hardness
 *   property starts to degrade against modern attackers with
 *   ASIC-flavoured hardware.
 *
 * These are **legality-of-production-use** minimums, not
 * cryptographic-spec minimums. The PHC parser separately rejects
 * structural illegalities (`scrypt blockSize < 1`, `parallelisation
 * < 1`, `pbkdf2 iterations < 1`, etc.) so misshapen stored hashes
 * still fail gracefully at parse time.
 */
export class MinimumWorkFactorEnforcer
{
    public static readonly displayName: string = "MinimumWorkFactorEnforcer";

    /**
     * PBKDF2 iteration floors by inner digest (OWASP 2023).
     *
     *   - sha256 / sha384 → 600,000
     *   - sha512          → 210,000
     *
     * SHA-512's lower iteration count reflects that each iteration
     * is more expensive on 64-bit CPUs — the two pairings target the
     * same per-hash duration.
     */
    public static readonly PBKDF2_MINIMUM_ITERATIONS: Readonly<Record<Pbkdf2Digest, number>> = Object.freeze({
        sha256: 600_000,
        sha384: 600_000,
        sha512: 210_000,
    });

    /**
     * bcrypt's rounds floor. `< 10` is too cheap to crack on modern
     * hardware; the practical industry baseline is 10–12. The
     * framework's userland template defaults to 12.
     */
    public static readonly BCRYPT_MINIMUM_ROUNDS = 10;

    /**
     * scrypt's cost (`N`) floor — RFC 7914 §2 interactive baseline
     * and the framework's userland template default. Must be a power
     * of two; this value is exactly 2^14.
     */
    public static readonly SCRYPT_MINIMUM_COST = 16384;

    /**
     * Validate the three work-factor-bearing config blocks against
     * their minimum-security floors. Throws
     * `HashingConfigBelowMinimumError` for the first violation found;
     * remaining checks short-circuit because a boot that fails one
     * minimum has already failed loud enough that surfacing the next
     * one in the same error trace adds nothing.
     */
    public static enforce(
        pbkdf2: Pbkdf2Config,
        bcrypt: BcryptConfig,
        scrypt: ScryptConfig,
    ): void
    {
        this.enforcePbkdf2(pbkdf2);
        this.enforceBcrypt(bcrypt);
        this.enforceScrypt(scrypt);
    }

    private static enforcePbkdf2(config: Pbkdf2Config): void
    {
        const minimum = this.PBKDF2_MINIMUM_ITERATIONS[config.digest];

        if (config.iterations < minimum)
        {
            throw new HashingConfigBelowMinimumError(
                "hashing.pbkdf2.iterations",
                config.iterations,
                minimum,
                `OWASP 2023 mandates at least ${minimum} iterations for ` +
                `PBKDF2-HMAC-${config.digest.toUpperCase()}.`,
            );
        }
    }

    private static enforceBcrypt(config: BcryptConfig): void
    {
        if (config.rounds < this.BCRYPT_MINIMUM_ROUNDS)
        {
            throw new HashingConfigBelowMinimumError(
                "hashing.bcrypt.rounds",
                config.rounds,
                this.BCRYPT_MINIMUM_ROUNDS,
                `bcrypt rounds below ${this.BCRYPT_MINIMUM_ROUNDS} leave cracking too ` +
                `cheap on modern hardware; the industry baseline is 10–12 and the ` +
                `framework default is 12.`,
            );
        }
    }

    private static enforceScrypt(config: ScryptConfig): void
    {
        if (config.cost < this.SCRYPT_MINIMUM_COST)
        {
            throw new HashingConfigBelowMinimumError(
                "hashing.scrypt.cost",
                config.cost,
                this.SCRYPT_MINIMUM_COST,
                `scrypt's cost parameter (\`N\`) must be at least ${this.SCRYPT_MINIMUM_COST} ` +
                `(2^14) — the RFC 7914 §2 baseline for interactive password hashing and ` +
                `the framework default. Below this the memory-hardness property degrades.`,
            );
        }

        // scrypt's `N` MUST be a power of two by RFC 7914 — both
        // `node:crypto.scrypt` and the algorithm spec reject non-PoT
        // values, but at *runtime* (first `Hash.make` call), not at
        // boot. Worse: our own `PhcStringParser.serialiseScrypt`
        // would silently round a non-PoT cost via `Math.round(Math.log2(cost))`
        // if the serialiser were ever reached with a bad value,
        // producing PHC strings that disagree with the configured
        // params. Reject at boot with a clear, key-naming error so
        // a hand-edited `cost: 16000` (or any non-PoT value) fails
        // immediately with module-specific context instead of as an
        // opaque `node:crypto` error on the first request.
        //
        // `Number.isInteger(Math.log2(n))` is the cleanest predicate:
        //   - log2(power of two) → exact integer
        //   - log2(non-power of two) → non-integer
        //   - log2(0) → -Infinity → not integer
        //   - log2(negative) → NaN → not integer
        // — covering every edge case in one expression.
        if (Number.isInteger(Math.log2(config.cost)) === false)
        {
            throw new HashingConfigInvalidError(
                "hashing.scrypt.cost",
                config.cost,
                "must be a power of two",
                `scrypt's cost parameter (\`N\`) must be a power of two by RFC 7914 ` +
                `(e.g. 16384, 32768, 65536). Non-power-of-two values are rejected by ` +
                `\`node:crypto.scrypt\` at runtime and silently rounded by the framework's ` +
                `PHC serialiser — neither is acceptable. Pick the nearest power of two ` +
                `at or above ${this.SCRYPT_MINIMUM_COST}.`,
            );
        }
    }
}
