import { createHmac } from "node:crypto";
import { Argon2idDriver } from "@voltis/modules/Hashing/Drivers/Argon2idDriver";
import { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { InvalidHashFormatError } from "@voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { UnsupportedAlgorithmError } from "@voltis/modules/Hashing/Errors/UnsupportedAlgorithmError";
import { Calibrator } from "@voltis/modules/Hashing/Internal/Calibrator";
import { PhcStringParser } from "@voltis/modules/Hashing/Internal/PhcStringParser";
import type { HashingConfigShape } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { Argon2idHashInfo, HashInfo } from "@voltis/modules/Hashing/Types/HashInfo";
import { Result } from "@voltis/modules/Utilities/Result";

/**
 * The engine backing the static `Hash` facade and userland's
 * DI-injectable handle for password hashing.
 *
 * Three concerns live here, kept tightly bounded so each remains
 * obvious:
 *
 *   1. **Driver dispatch.** Holds the four drivers in a `Record`
 *      keyed by `HashAlgorithm` and selects one by name or by
 *      inferring from a stored hash's PHC prefix.
 *   2. **Pepper application.** Every `make` and `verify` runs the
 *      caller's plaintext through `HMAC-SHA256(pepper, password)`
 *      before handing it to the driver. Drivers therefore never see
 *      raw passwords — and don't have to decide how to encode them.
 *      An empty pepper short-circuits to UTF-8 bytes of the plaintext
 *      directly, so the OWASP-recommended layer is optional but
 *      always applied uniformly when present.
 *   3. **Calibration.** Delegates to `Calibrator` to retune the
 *      Argon2id driver's parameters in place. Exposed both via
 *      `Hash.calibrate(...)` for explicit warm-up calls and via the
 *      framework module's `boot()` hook for opt-in auto-tuning.
 *
 * `HashManager` is registered as a framework singleton in
 * `HashingFrameworkModule.register` and published onto the global
 * accessor so the static `Hash` facade can read it without a
 * container round-trip per call.
 */
export class HashManager
{
    public static readonly displayName: string = "HashManager";

    private static readonly PEPPER_ALGORITHM = "sha256";

    private readonly drivers: Readonly<Record<HashAlgorithm, HashDriver>>;
    private readonly defaultAlgorithm: HashAlgorithm;
    private readonly pepperBuffer: Buffer | null;

    public constructor(config: HashingConfigShape, drivers: Readonly<Record<HashAlgorithm, HashDriver>>)
    {
        this.drivers = drivers;
        this.defaultAlgorithm = config.default;

        // A zero-length pepper means "no pepper configured". Storing
        // `null` in that case lets the hot path skip the HMAC step
        // entirely and makes the pepper-free behaviour obvious from
        // the field's value alone.
        this.pepperBuffer = config.pepper.length > 0
            ? Buffer.from(config.pepper, "utf8")
            : null;
    }

    /**
     * The driver currently selected for new hashes. Either the
     * configured default (no argument) or an explicit named driver
     * for ad-hoc use (`Hash.driver('bcrypt').make(...)`).
     */
    public driver(name?: HashAlgorithm): HashDriver
    {
        const targetName = name ?? this.defaultAlgorithm;
        const driver = this.drivers[targetName];
        if (driver === undefined)
        {
            throw new UnsupportedAlgorithmError(targetName, Object.keys(this.drivers));
        }
        return driver;
    }

    /**
     * Produce a new password hash under the default driver. The
     * pepper is applied at this boundary before the driver sees the
     * input — see the class JSDoc for the rationale.
     */
    public async make(plaintext: string): Promise<string>
    {
        const preparedInput = this.applyPepper(plaintext);
        return await this.driver().make(preparedInput);
    }

    /**
     * Constant-time verification. The algorithm is inferred from the
     * stored hash's PHC prefix — verifying a bcrypt hash works even
     * when the configured default is Argon2id, which is what makes
     * incremental migration possible without dual-write logic.
     *
     * Returns `false` (never throws) for malformed or unknown-format
     * stored hashes, so call sites only need to branch on the
     * boolean.
     */
    public async verify(plaintext: string, storedHash: string): Promise<boolean>
    {
        const parseResult = PhcStringParser.parse(storedHash);
        if (parseResult.ok === false)
        {
            return false;
        }

        const driver = this.drivers[parseResult.value.algorithm];
        if (driver === undefined)
        {
            return false;
        }

        const preparedInput = this.applyPepper(plaintext);
        return await driver.verify(preparedInput, storedHash);
    }

    /**
     * Whether the stored hash should be regenerated under the
     * current configuration. Returns `true` when:
     *
     *   1. The stored hash is unparseable (treat opaque data as
     *      stale).
     *   2. The stored algorithm differs from the current default
     *      driver — every existing hash on the old algorithm
     *      migrates on next login.
     *   3. The matching driver's `needsRehash` reports its own
     *      params are now insufficient.
     *
     * Pair with `verify` for transparent rehash-on-verify in the
     * future auth layer.
     */
    public needsRehash(storedHash: string): boolean
    {
        const parseResult = PhcStringParser.parse(storedHash);
        if (parseResult.ok === false)
        {
            return true;
        }

        if (parseResult.value.algorithm !== this.defaultAlgorithm)
        {
            return true;
        }

        return this.drivers[parseResult.value.algorithm].needsRehash(storedHash);
    }

    /**
     * Parse a stored hash into its public `HashInfo` shape. Returns
     * `Result.error(InvalidHashFormatError)` for unparseable input
     * — inspection of opaque data is a parser problem and `Result`
     * is the framework's canonical parser return type.
     */
    public inspect(storedHash: string): Result<HashInfo, InvalidHashFormatError>
    {
        return PhcStringParser.inspect(storedHash);
    }

    /**
     * Re-tune the Argon2id driver's working parameters by
     * benchmarking against `targetMs`. Mutates the driver instance
     * in place — subsequent `Hash.make` calls automatically use the
     * new parameters without any further wiring.
     *
     * Reaches for the Argon2id driver specifically because it is
     * the only driver whose parameters benefit from machine-specific
     * tuning; bcrypt's cost factor and scrypt/pbkdf2's iteration
     * counts are well-understood enough to set statically.
     */
    public async calibrate(options?: { readonly targetMs?: number; readonly maxMemoryMb?: number }): Promise<Argon2idHashInfo>
    {
        const argon2idDriver = this.drivers[HashAlgorithm.Argon2id];
        if (argon2idDriver instanceof Argon2idDriver === false)
        {
            // Defensive: we only get here if the framework module's
            // wiring was tampered with. Surface the misuse clearly
            // rather than silently producing the wrong parameters.
            throw new UnsupportedAlgorithmError(
                HashAlgorithm.Argon2id,
                Object.keys(this.drivers),
                { cause: new Error("HashManager.calibrate requires the Argon2id driver to be the canonical Argon2idDriver instance") }
            );
        }

        return await Calibrator.calibrate(argon2idDriver, {
            enabled: true,
            targetMs: options?.targetMs ?? 200,
            maxMemoryMb: options?.maxMemoryMb ?? 64,
        });
    }

    /**
     * Apply the configured pepper to a plaintext password, returning
     * the buffer the driver should hash. Uses HMAC-SHA256 so the
     * input is uniformly 32 bytes regardless of the original
     * password length — sidestepping bcrypt's 72-byte truncation
     * and any string-encoding ambiguities in the underlying drivers.
     */
    private applyPepper(plaintext: string): Buffer
    {
        if (this.pepperBuffer === null)
        {
            return Buffer.from(plaintext, "utf8");
        }

        const hmac = createHmac(HashManager.PEPPER_ALGORITHM, this.pepperBuffer);
        hmac.update(plaintext, "utf8");
        return hmac.digest();
    }
}
