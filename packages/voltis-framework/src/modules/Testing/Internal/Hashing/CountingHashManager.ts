import { Argon2idDriver } from "@voltis/modules/Hashing/Drivers/Argon2idDriver";
import { BcryptDriver } from "@voltis/modules/Hashing/Drivers/BcryptDriver";
import type { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import { Pbkdf2Driver } from "@voltis/modules/Hashing/Drivers/Pbkdf2Driver";
import { ScryptDriver } from "@voltis/modules/Hashing/Drivers/ScryptDriver";
import type { HashingConfigShape } from "@voltis/modules/Hashing/Config/HashingConfig";
import { HashManager } from "@voltis/modules/Hashing/HashManager";
import type { PasswordHashOptions } from "@voltis/modules/Hashing/Types/PasswordHashOptions";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import { hashingConfig } from "@voltis/modules/Testing/Internal/Hashing/HashingFixtureDefaults";

/**
 * A real hash manager that counts the hashes it makes and the passwords
 * it verifies, so a case can pin how much hashing a call did: a failed
 * sign-in verifies one password whatever made it fail, which is what
 * keeps its time the same for an address with no account.
 *
 * It hashes with the drivers the Hashing module builds, at the settings
 * of `HashingFixtureDefaults` unless a case gives others, so a hash it
 * makes verifies under the real module and the other way round.
 */
export class CountingHashManager extends HashManager
{
    public static override readonly displayName: string = "CountingHashManager";

    private verificationsRun: number = 0;

    private hashesMade: number = 0;

    private constructor(config: HashingConfigShape, drivers: Readonly<Record<HashAlgorithm, HashDriver>>)
    {
        super(config, drivers);
    }

    /** A manager over the four drivers, built from `config`, the fixture defaults when none is given. */
    public static create(config: HashingConfigShape = hashingConfig): CountingHashManager
    {
        return new CountingHashManager(config, {
            [HashAlgorithm.Argon2id]: new Argon2idDriver(config.argon2id),
            [HashAlgorithm.Bcrypt]: new BcryptDriver(config.bcrypt),
            [HashAlgorithm.Scrypt]: new ScryptDriver(config.scrypt),
            [HashAlgorithm.Pbkdf2]: new Pbkdf2Driver(config.pbkdf2),
        });
    }

    /** How many passwords `verify()` has checked since the manager was made or last reset. */
    public get verificationCount(): number
    {
        return this.verificationsRun;
    }

    /** How many hashes `make()` has made since the manager was made or last reset. */
    public get hashCount(): number
    {
        return this.hashesMade;
    }

    /** Sets both counts back to none, for a case that counts only what one call does. */
    public resetCounts(): void
    {
        this.verificationsRun = 0;
        this.hashesMade = 0;
    }

    public override async make(plaintext: string, options?: PasswordHashOptions): Promise<string>
    {
        this.hashesMade += 1;

        return await super.make(plaintext, options);
    }

    public override async verify(plaintext: string, storedHash: string, options?: PasswordHashOptions): Promise<boolean>
    {
        this.verificationsRun += 1;

        return await super.verify(plaintext, storedHash, options);
    }
}
