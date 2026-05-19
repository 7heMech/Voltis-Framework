import { InvalidHashFormatError } from "@voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { PhcStringParser } from "@voltis/modules/Hashing/Internal/PhcStringParser";
import type { Argon2idConfig } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { HashInfo } from "@voltis/modules/Hashing/Types/HashInfo";
import { Result } from "@voltis/modules/Utilities/Result";

/**
 * Argon2id driver — the framework default. Backed by `Bun.password`
 * (libsodium under the hood), which is zero-dep and handles salt
 * generation, PHC serialisation, and verification end-to-end.
 *
 * Parameters this driver respects: `memoryCost` (KiB) and `timeCost`
 * (iterations). The `parallelism` value is retained on the instance
 * for `needsRehash` comparisons and `inspect` reporting, but is not
 * sent to `Bun.password.hash` — libsodium fixes Argon2id's parallelism
 * at 1, and Bun does not expose a knob for it. Hashes produced here
 * therefore carry `p=1` in their PHC strings regardless of the
 * configured `parallelism`. The config field is kept in the public
 * shape because (a) it documents intent — a future Bun release may
 * surface the option, (b) it lets `needsRehash` flag hashes produced
 * by an external Argon2id implementation that used a different `p`,
 * and (c) it keeps the config diff readable when migrating.
 *
 * TODO: when Bun exposes parallelism on `Bun.password.hash`, wire
 * `this.parallelismValue` into the options object here.
 */
export class Argon2idDriver extends HashDriver
{
    public static override readonly displayName: string = "Argon2idDriver";

    public override readonly algorithm = HashAlgorithm.Argon2id;

    private memoryCostValue: number;
    private timeCostValue: number;
    private parallelismValue: number;

    public constructor(config: Argon2idConfig)
    {
        super();
        this.memoryCostValue = config.memoryCost;
        this.timeCostValue = config.timeCost;
        this.parallelismValue = config.parallelism;
    }

    public get memoryCost(): number
    {
        return this.memoryCostValue;
    }

    public get timeCost(): number
    {
        return this.timeCostValue;
    }

    public get parallelism(): number
    {
        return this.parallelismValue;
    }

    /**
     * Replace the driver's working parameters in place. Called by
     * `Calibrator` after a successful benchmark — the manager holds a
     * single driver instance, so mutating its fields here propagates
     * to every subsequent `Hash.make` call without any further wiring.
     */
    public updateCalibratedParameters(parameters: { readonly memoryCost: number; readonly timeCost: number; readonly parallelism?: number }): void
    {
        this.memoryCostValue = parameters.memoryCost;
        this.timeCostValue = parameters.timeCost;
        
        if (parameters.parallelism !== undefined)
        {
            this.parallelismValue = parameters.parallelism;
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
        // Bun.password.verify auto-detects the algorithm from the PHC
        // prefix, so we don't have to pre-validate. It also handles
        // the timing-safe comparison internally — no need to wrap
        // with `timingSafeEqual` here.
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
        if (parsed.parallelism < this.parallelismValue)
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
