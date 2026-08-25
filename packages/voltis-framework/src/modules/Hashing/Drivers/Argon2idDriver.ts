import { InvalidHashFormatError } from "@voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { PhcStringParser } from "@voltis/modules/Hashing/Internal/PhcStringParser";
import type { Argon2idConfig } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { HashInfo } from "@voltis/modules/Hashing/Types/HashInfo";
import { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * Argon2id driver — the framework default. Backed by `Bun.password`
 * (libsodium under the hood), which is zero-dep and handles salt
 * generation, PHC serialisation, and verification end-to-end.
 *
 * Parameters this driver respects: `memoryCost` (KiB) and `timeCost`
 * (iterations). Parallelism is intentionally pinned internally at
 * `BUN_LIBSODIUM_PARALLELISATION` (1) and not exposed in `Argon2idConfig`
 * — `Bun.password.hash` does not surface the `p` parameter and
 * libsodium fixes it at 1, so any user-configurable value would ship
 * inert and create a footgun (config diff looks meaningful, runtime
 * behaviour unchanged). The constant is still reported through
 * `inspect()` (read from the PHC string) and used by `needsRehash`
 * for forward-compatibility — when the parallelisation option lands the
 * comparison already does the right thing.
 *
 * TODO (internal): when `Bun.password.hash` exposes a `parallelisation`
 * option, re-introduce `parallelisation` on `Argon2idConfig`, read it
 * here, and wire it into the options object passed to `Bun.password.hash`
 * below. `Calibrator` can then also adjust `p` as part of its scaling
 * loop. The existing `needsRehash` comparison (`parsed.parallelisation <
 * this.parallelisationValue`) and the `updateCalibratedParameters`
 * signature already accommodate the future shape; no other call site
 * changes are required.
 */
export class Argon2idDriver extends HashDriver
{
    public static override readonly displayName: string = "Argon2idDriver";

    public override readonly algorithm = HashAlgorithm.Argon2id;

    /**
     * The Argon2id parallelisation (`p`) that `Bun.password.hash` /
     * libsodium emits today. See the class JSDoc for the rationale on
     * hardcoding rather than reading from config.
     *
     * Spelling note: the identifier uses British "parallelisation" for
     * codebase-wide consistency (matching `ScryptConfig.parallelisation`
     * and the project's British-English naming rule). The Argon2 RFC
     * describes the same parameter in prose as "parallelism", and the
     * PHC wire format uses just `p=<value>` — neither name is
     * externally mandated, so the framework picks the spelling that
     * matches everything else in the module. The wire format on the
     * stored PHC string is unchanged.
     */
    private static readonly BUN_LIBSODIUM_PARALLELISATION = 1;

    private memoryCostValue: number;
    private timeCostValue: number;
    private parallelisationValue: number;

    public constructor(config: Argon2idConfig)
    {
        super();
        this.memoryCostValue = config.memoryCost;
        this.timeCostValue = config.timeCost;
        this.parallelisationValue = Argon2idDriver.BUN_LIBSODIUM_PARALLELISATION;
    }

    public get memoryCost(): number
    {
        return this.memoryCostValue;
    }

    public get timeCost(): number
    {
        return this.timeCostValue;
    }

    public get parallelisation(): number
    {
        return this.parallelisationValue;
    }

    /**
     * Replace the driver's working parameters in place. Called by
     * `Calibrator` after a successful benchmark — the manager holds a
     * single driver instance, so mutating its fields here propagates
     * to every subsequent `Hash.make` call without any further wiring.
     */
    public updateCalibratedParameters(parameters: { readonly memoryCost: number; readonly timeCost: number; readonly parallelisation?: number }): void
    {
        this.memoryCostValue = parameters.memoryCost;
        this.timeCostValue = parameters.timeCost;
        
        if (parameters.parallelisation !== undefined)
        {
            this.parallelisationValue = parameters.parallelisation;
        }
    }

    public override async make(preparedInput: Buffer): Promise<string>
    {
        return await Bun.password.hash(preparedInput, {
            algorithm: "argon2id",
            memoryCost: this.memoryCostValue,
            timeCost: this.timeCostValue,
        });
    }

    public override async verify(preparedInput: Buffer, storedHash: string): Promise<boolean>
    {
        // `Bun.password.verify` auto-detects the algorithm from the
        // PHC prefix and will happily verify a bcrypt hash if it's
        // handed one — which would let `Argon2idDriver.verify(input,
        // bcryptHash)` return `true` for a matching plaintext. That
        // violates the documented `HashDriver.verify` contract
        // ("returns `false` when the algorithm tag does not match
        // this driver"). `HashManager.verify` is safe because it
        // pre-routes by algorithm, but the bare driver is publicly
        // reachable via `Hash.driver(HashAlgorithm.Argon2id).verify`,
        // so the self-guard has to live here too. Mirrors the
        // analogous guard in `ScryptDriver.verify` and
        // `Pbkdf2Driver.verify`.
        const parseResult = PhcStringParser.parse(storedHash);
        if (parseResult.ok === false || parseResult.value.algorithm !== HashAlgorithm.Argon2id)
        {
            return false;
        }

        // Bun.password.verify still handles the timing-safe
        // comparison internally — no need to wrap with
        // `timingSafeEqual` here.
        try
        {
            return await Bun.password.verify(preparedInput, storedHash);
        }
        catch
        {
            // Bun throws on unparseable input; we collapse that to
            // "not verified" so the caller only has to branch on the
            // boolean. The same plaintext + a fresh `Hash.make` will
            // happily produce a verifiable hash on the next attempt.
            return false;
        }
    }

    public override needsRehash(storedHash: string): boolean
    {
        const parseResult = PhcStringParser.parse(storedHash);
        if (parseResult.ok === false)
        {
            return true;
        }

        const parsed = parseResult.value;
        if (parsed.algorithm !== HashAlgorithm.Argon2id)
        {
            return true;
        }

        if (parsed.memoryCost < this.memoryCostValue)
        {
            return true;
        }
        if (parsed.timeCost < this.timeCostValue)
        {
            return true;
        }
        if (parsed.parallelisation < this.parallelisationValue)
        {
            return true;
        }

        return false;
    }

    public override inspect(storedHash: string): Result<HashInfo, InvalidHashFormatError>
    {
        return PhcStringParser.inspect(storedHash);
    }
}
