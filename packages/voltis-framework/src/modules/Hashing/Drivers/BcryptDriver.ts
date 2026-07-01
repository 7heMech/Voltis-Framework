import { InvalidHashFormatError } from "@voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { PhcStringParser } from "@voltis/modules/Hashing/Internal/PhcStringParser";
import type { BcryptConfig } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { HashInfo } from "@voltis/modules/Hashing/Types/HashInfo";
import { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * bcrypt driver. Backed by `Bun.password` — like the Argon2id driver,
 * everything (salt, PHC serialisation, version handling, timing-safe
 * verify) is delegated to libsodium / OpenSSL under the hood.
 *
 * bcrypt is supported primarily for migration paths: apps already
 * holding bcrypt hashes can verify against the existing data while
 * new hashes go to Argon2id (the default), and `Hash.needsRehash`
 * will flag every existing bcrypt hash for upgrade on next login.
 *
 * bcrypt's documented 72-byte input truncation does not affect this
 * driver because the manager applies the pepper as `HMAC-SHA512` —
 * the input the driver actually sees is the 64-byte HMAC digest,
 * still well under bcrypt's truncation boundary. When the pepper is
 * disabled, the raw password bytes are passed in, and bcrypt's
 * 72-byte truncation applies as it would anywhere.
 */
export class BcryptDriver extends HashDriver
{
    public static override readonly displayName: string = "BcryptDriver";

    public override readonly algorithm = HashAlgorithm.Bcrypt;

    private readonly rounds: number;

    public constructor(config: BcryptConfig)
    {
        super();
        this.rounds = config.rounds;
    }

    public get cost(): number
    {
        return this.rounds;
    }

    public override async make(preparedInput: Buffer): Promise<string>
    {
        return await Bun.password.hash(preparedInput, {
            algorithm: "bcrypt",
            cost: this.rounds,
        });
    }

    public override async verify(preparedInput: Buffer, storedHash: string): Promise<boolean>
    {
        // Mirror of the Argon2id driver's self-guard.
        // `Bun.password.verify` auto-detects the algorithm from the
        // PHC prefix and would happily verify an Argon2id hash
        // against this bcrypt driver — violating the documented
        // `HashDriver.verify` contract ("returns `false` when the
        // algorithm tag does not match this driver"). The bare
        // driver is publicly reachable via `Hash.driver(HashAlgorithm.Bcrypt).verify`,
        // so the algorithm check has to live at the driver level
        // rather than relying on `HashManager.verify`'s pre-routing.
        const parseResult = PhcStringParser.parse(storedHash);
        if (parseResult.ok === false || parseResult.value.algorithm !== HashAlgorithm.Bcrypt)
        {
            return false;
        }

        try
        {
            return await Bun.password.verify(preparedInput, storedHash);
        }
        catch
        {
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
        if (parsed.algorithm !== HashAlgorithm.Bcrypt)
        {
            return true;
        }

        // Older $2a$ hashes pre-date the wraparound fix from bcrypt
        // 1.0.4 / OpenBSD; they should be upgraded to $2b$ regardless
        // of cost. $2y$ is the PHP-flavoured fix and is functionally
        // equivalent to $2b$ for verification, but new hashes always
        // emit $2b$ via Bun.password, so we flag $2y$ for rehash too
        // when paired with the current default driver.
        if (parsed.version !== "2b")
        {
            return true;
        }

        if (parsed.cost < this.rounds)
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
