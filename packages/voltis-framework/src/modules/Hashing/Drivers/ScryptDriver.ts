import { InvalidHashFormatError } from "#voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { HashDriver } from "#voltis/modules/Hashing/Drivers/HashDriver";
import { CryptoUtilities } from "#voltis/modules/Hashing/Internal/CryptoUtilities";
import { PhcStringParser } from "#voltis/modules/Hashing/Internal/PhcStringParser";
import type { ScryptConfig } from "#voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import type { HashInfo } from "#voltis/modules/Hashing/Types/HashInfo";
import { Result } from "#voltis/modules/Utilities/Result/Result";

/**
 * scrypt driver. Backed by `node:crypto.scrypt` (BoringSSL-backed in
 * Bun ≥ 1.2.6) so there is no native binary or npm dep to ship.
 *
 * The PHC string format produced here is module-defined — scrypt has
 * no universally agreed PHC encoding — and follows the shape
 * `$scrypt$ln=<log2N>,r=<r>,p=<p>$<salt_b64>$<hash_b64>`. The
 * `keyLength` is implicit in the hash byte length and recovered
 * during parsing. See `PhcStringParser.serialiseScrypt` for the
 * canonical writer.
 *
 * Memory budgeting: scrypt's `maxmem` option caps allocation per
 * hash. `node:crypto` defaults to 32 MiB which is too low for any
 * `N >= 2^15`; this driver computes the required memory as
 * `128 * N * r * p` bytes with a 2× safety margin, falling back to
 * 32 MiB when the formula produces a smaller number.
 */
export class ScryptDriver extends HashDriver
{
    public static override readonly displayName: string = "ScryptDriver";

    public override readonly algorithm = HashAlgorithm.Scrypt;

    private static readonly SALT_BYTES = 16;
    private static readonly MIN_MAXMEM_BYTES = 32 * 1024 * 1024;

    private readonly cost: number;
    private readonly blockSize: number;
    private readonly parallelisation: number;
    private readonly keyLength: number;

    public constructor(config: ScryptConfig)
    {
        super();
        this.cost = config.cost;
        this.blockSize = config.blockSize;
        this.parallelisation = config.parallelisation;
        this.keyLength = config.keyLength;
    }

    public override async make(preparedInput: Buffer): Promise<string>
    {
        const salt = await CryptoUtilities.randomBytesAsync(ScryptDriver.SALT_BYTES);
        const derived = await CryptoUtilities.scryptAsync(
            preparedInput,
            salt,
            this.keyLength,
            {
                N: this.cost,
                r: this.blockSize,
                p: this.parallelisation,
                maxmem: ScryptDriver.computeMaxMemory(this.cost, this.blockSize, this.parallelisation),
            }
        );
        return PhcStringParser.serialiseScrypt(
            this.cost,
            this.blockSize,
            this.parallelisation,
            salt,
            derived
        );
    }

    public override async verify(preparedInput: Buffer, storedHash: string): Promise<boolean>
    {
        const parseResult = PhcStringParser.parse(storedHash);
        if (parseResult.ok === false)
        {
            return false;
        }

        const parsed = parseResult.value;
        if (parsed.algorithm !== HashAlgorithm.Scrypt)
        {
            return false;
        }

        const derived = await CryptoUtilities.scryptAsync(
            preparedInput,
            parsed.salt,
            parsed.keyLength,
            {
                N: parsed.cost,
                r: parsed.blockSize,
                p: parsed.parallelisation,
                maxmem: ScryptDriver.computeMaxMemory(parsed.cost, parsed.blockSize, parsed.parallelisation),
            }
        );

        return CryptoUtilities.timingSafeEqual(derived, parsed.hash);
    }

    public override needsRehash(storedHash: string): boolean
    {
        const parseResult = PhcStringParser.parse(storedHash);
        if (parseResult.ok === false)
        {
            return true;
        }

        const parsed = parseResult.value;
        if (parsed.algorithm !== HashAlgorithm.Scrypt)
        {
            return true;
        }

        if (parsed.cost < this.cost)
        {
            return true;
        }
        if (parsed.blockSize < this.blockSize)
        {
            return true;
        }
        if (parsed.parallelisation < this.parallelisation)
        {
            return true;
        }
        if (parsed.keyLength < this.keyLength)
        {
            return true;
        }

        return false;
    }

    public override inspect(storedHash: string): Result<HashInfo, InvalidHashFormatError>
    {
        return PhcStringParser.inspect(storedHash);
    }

    /**
     * Compute the `maxmem` ceiling to pass to `crypto.scrypt`. The
     * scrypt spec requires `128 * N * r * p` bytes of working
     * memory; we double that to absorb internal overhead and BoringSSL
     * allocator slack, then floor at 32 MiB to match node:crypto's
     * default for small-parameter cases.
     */
    private static computeMaxMemory(cost: number, blockSize: number, parallelisation: number): number
    {
        const required = 128 * cost * blockSize * parallelisation * 2;
        return Math.max(required, ScryptDriver.MIN_MAXMEM_BYTES);
    }
}
