import { InvalidHashFormatError } from "#voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { HashDriver } from "#voltis/modules/Hashing/Drivers/HashDriver";
import { CryptoUtilities } from "#voltis/modules/Hashing/Internal/CryptoUtilities";
import { PhcStringParser } from "#voltis/modules/Hashing/Internal/PhcStringParser";
import type { Pbkdf2Config } from "#voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import type { HashInfo } from "#voltis/modules/Hashing/Types/HashInfo";
import type { Pbkdf2Digest } from "#voltis/modules/Hashing/Types/Pbkdf2Digest";
import { Result } from "#voltis/modules/Utilities/Result/Result";

/**
 * PBKDF2 driver. Backed by `node:crypto.pbkdf2` (BoringSSL-backed in
 * Bun ≥ 1.2.6). Supported primarily for compliance regimes that
 * mandate PBKDF2 (NIST SP 800-132, FIPS 140-2 / 140-3) — for new
 * deployments without a compliance constraint, prefer Argon2id.
 *
 * The PHC string format produced here is module-defined and follows
 * the shape `$pbkdf2-<digest>$i=<iterations>$<salt_b64>$<hash_b64>`.
 * The inner HMAC digest is encoded in the algorithm tag rather than
 * as a separate parameter — the tag is what `needsRehash` and the
 * driver's own dispatch logic compare against.
 *
 * Iteration count defaults to 210,000 with SHA-512 in the userland
 * config template — the OWASP 2023 recommendation for the SHA-512
 * inner-digest tuple (PBKDF2-HMAC-SHA256's equivalent is 600,000;
 * the two pairings target roughly the same per-hash duration because
 * SHA-512 is the slower primitive per iteration). The driver enforces
 * this indirectly via `needsRehash`: any stored hash with fewer
 * iterations than the current config — or a different inner digest —
 * is flagged for upgrade.
 */
export class Pbkdf2Driver extends HashDriver
{
    public static override readonly displayName: string = "Pbkdf2Driver";

    public override readonly algorithm = HashAlgorithm.Pbkdf2;

    private static readonly SALT_BYTES = 16;

    private readonly iterations: number;
    private readonly keyLength: number;
    private readonly digest: Pbkdf2Digest;

    public constructor(config: Pbkdf2Config)
    {
        super();
        this.iterations = config.iterations;
        this.keyLength = config.keyLength;
        this.digest = config.digest;
    }

    public override async make(preparedInput: Buffer): Promise<string>
    {
        const salt = await CryptoUtilities.randomBytesAsync(Pbkdf2Driver.SALT_BYTES);
        const derived = await CryptoUtilities.pbkdf2Async(
            preparedInput,
            salt,
            this.iterations,
            this.keyLength,
            this.digest
        );
        return PhcStringParser.serialisePbkdf2(this.digest, this.iterations, salt, derived);
    }

    public override async verify(preparedInput: Buffer, storedHash: string): Promise<boolean>
    {
        const parseResult = PhcStringParser.parse(storedHash);
        if (parseResult.ok === false)
        {
            return false;
        }

        const parsed = parseResult.value;
        if (parsed.algorithm !== HashAlgorithm.Pbkdf2)
        {
            return false;
        }

        const derived = await CryptoUtilities.pbkdf2Async(
            preparedInput,
            parsed.salt,
            parsed.iterations,
            parsed.keyLength,
            parsed.digest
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
        if (parsed.algorithm !== HashAlgorithm.Pbkdf2)
        {
            return true;
        }

        // The inner digest is part of the algorithm identity for
        // PBKDF2 — switching from SHA-256 to SHA-512 (or vice versa)
        // is a meaningful change that should trigger a rehash.
        if (parsed.digest !== this.digest)
        {
            return true;
        }

        if (parsed.iterations < this.iterations)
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
}
