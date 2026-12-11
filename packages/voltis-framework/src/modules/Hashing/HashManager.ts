import { createHmac } from "node:crypto";
import { Argon2idDriver } from "#voltis/modules/Hashing/Drivers/Argon2idDriver";
import { HashDriver } from "#voltis/modules/Hashing/Drivers/HashDriver";
import { InvalidHashFormatError } from "#voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { MalformedPlaintextError } from "#voltis/modules/Hashing/Errors/MalformedPlaintextError";
import { UnsupportedAlgorithmError } from "#voltis/modules/Hashing/Errors/UnsupportedAlgorithmError";
import { Calibrator } from "#voltis/modules/Hashing/Internal/Calibrator";
import { PasswordNormalisation } from "#voltis/modules/Hashing/Internal/PasswordNormalisation";
import { PhcStringParser } from "#voltis/modules/Hashing/Internal/PhcStringParser";
import type { HashingConfigShape } from "#voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import type { Argon2idHashInfo, HashInfo } from "#voltis/modules/Hashing/Types/HashInfo";
import type { PasswordHashOptions } from "#voltis/modules/Hashing/Types/PasswordHashOptions";
import { Result } from "#voltis/modules/Utilities/Result/Result";

/**
 * The engine backing the static `Hash` facade and userland's
 * DI-injectable handle for password hashing.
 *
 * Four concerns live here, kept tightly bounded so each remains
 * obvious:
 *
 *   1. **Driver dispatch.** Holds the four drivers in a `Record`
 *      keyed by `HashAlgorithm` and selects one by name or by
 *      inferring from a stored hash's PHC prefix.
 *   2. **Normalisation.** Every `make` and `verify` first rewrites
 *      the password into Unicode NFKC, so one password typed in two
 *      Unicode forms is one password, unless the
 *      `hashing.normalisePasswords` setting or the call's own
 *      `normalise` option turns it off. `PasswordNormalisation` owns
 *      the choice, and both verbs ask it, so they cannot disagree.
 *   3. **Pepper application.** Every `make` and `verify` then runs
 *      that text through `HMAC-SHA512(pepper, password)` before
 *      handing it to the driver. Drivers therefore never see raw
 *      passwords — and don't have to decide how to encode them. An
 *      empty pepper short-circuits to UTF-8 bytes of the text
 *      directly, so the OWASP-recommended layer is optional but
 *      always applied uniformly when present. (SHA-512 chosen over
 *      SHA-256 for operational reasons — see `PEPPER_ALGORITHM`.)
 *   4. **Calibration.** Delegates to `Calibrator` to retune the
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

    /**
     * The HMAC algorithm used by the pepper layer. SHA-512 is chosen
     * over SHA-256 for the same operational reasons documented on
     * `Hasher.generateToken`: ~1.3–1.6× faster on the 64-bit Bun
     * runtime (SHA-512 operates on 64-bit words natively), and the
     * choice some compliance frameworks prefer. **Not** a security
     * upgrade — HMAC-SHA256 with a properly-sized pepper already
     * offers ~128-bit forgery resistance, well beyond any practical
     * attack; the pepper's protection comes from the secret value
     * being unknown to the attacker, not the HMAC algorithm.
     *
     * Side effect: prepared-input buffer is now 64 bytes (SHA-512
     * output) instead of 32 (SHA-256 output). Still well under
     * bcrypt's 72-byte truncation boundary, still inert for the other
     * three drivers which take arbitrary-length input.
     */
    private static readonly PEPPER_ALGORITHM = "sha512";

    private readonly drivers: Readonly<Record<HashAlgorithm, HashDriver>>;
    private readonly defaultAlgorithm: HashAlgorithm;
    private readonly pepperBuffer: Buffer | null;
    private readonly passwordNormalisation: PasswordNormalisation;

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

        this.passwordNormalisation = PasswordNormalisation.fromSetting(config.normalisePasswords);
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
     * password is normalised and the pepper applied at this boundary
     * before the driver sees the input — see the class JSDoc for the
     * rationale. `options.normalise` decides the normalisation for
     * this call alone.
     *
     * Text that is not well-formed throws `MalformedPlaintextError`: a
     * lone surrogate has no UTF-8 form, so its hash would also be the
     * hash of other text.
     */
    public async make(plaintext: string, options?: PasswordHashOptions): Promise<string>
    {
        if (plaintext.isWellFormed() === false)
        {
            throw new MalformedPlaintextError();
        }

        const preparedInput = this.prepareForDriver(plaintext, this.passwordNormalisation.isAppliedTo(options));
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
     * boolean. Text that is not well-formed is answered `false` too,
     * at once: `make()` refuses such text, and encoded it would read as
     * other text, so no stored hash is its own.
     *
     * The password is prepared as `make` prepares it, so a hash
     * verifies only when both calls made the same choice about
     * normalisation. `options.normalise` decides it for this call
     * alone: `false` checks the password exactly as given. An option
     * the call cannot take throws, whatever the stored hash is.
     */
    public async verify(plaintext: string, storedHash: string, options?: PasswordHashOptions): Promise<boolean>
    {
        const normalisesPassword = this.passwordNormalisation.isAppliedTo(options);

        if (plaintext.isWellFormed() === false)
        {
            return false;
        }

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

        const preparedInput = this.prepareForDriver(plaintext, normalisesPassword);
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
     * The bytes a driver hashes or checks for a password: the
     * password's text, normalised when this call normalises it, then
     * the configured pepper applied. The pepper uses HMAC-SHA512 so
     * the input is uniformly 64 bytes regardless of the original
     * password length — sidestepping bcrypt's 72-byte truncation and
     * any string-encoding ambiguities in the underlying drivers.
     */
    private prepareForDriver(plaintext: string, normalisesPassword: boolean): Buffer
    {
        const passwordText = normalisesPassword ? PasswordNormalisation.normalise(plaintext) : plaintext;

        if (this.pepperBuffer === null)
        {
            return Buffer.from(passwordText, "utf8");
        }

        const hmac = createHmac(HashManager.PEPPER_ALGORITHM, this.pepperBuffer);
        hmac.update(passwordText, "utf8");
        return hmac.digest();
    }
}
