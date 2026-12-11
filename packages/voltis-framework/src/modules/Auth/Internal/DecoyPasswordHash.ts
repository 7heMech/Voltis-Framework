import type { HashManager } from "#voltis/modules/Hashing/HashManager";

/**
 * The hash a sign-in checks a password against when there is no real
 * one to check: for an address nobody has, an account with no password,
 * and a stored hash that cannot be read.
 *
 * Checking a password is slow on purpose. Without this, a sign-in for
 * an address with no account would answer at once, and the time an
 * answer takes would say which addresses have accounts. With it, every
 * failed sign-in runs one hash verification.
 *
 * It is a real hash of a random value nobody knows, made once per boot
 * with the configured hashing settings, so checking against it costs
 * what a real check costs. Its result is always discarded, so it can
 * sign nobody in. It is kept in memory and never stored.
 */
export class DecoyPasswordHash
{
    public static readonly displayName: string = "DecoyPasswordHash";

    /** The hash, or the one call that is making it. `null` until the first sign-in asks. */
    private pendingHash: Promise<string> | null = null;

    public constructor(private readonly hashManager: HashManager) {}

    /**
     * The decoy hash. The first call makes it, and calls made while it
     * is being made wait for that same one. A sign-in awaits this
     * before it looks its address up, whichever way the sign-in then
     * goes, so the time the first sign-in of a process takes says
     * nothing about its address either.
     */
    public async hash(): Promise<string>
    {
        if (this.pendingHash === null)
        {
            this.pendingHash = this.makeHash();
        }

        return await this.pendingHash;
    }

    private async makeHash(): Promise<string>
    {
        const randomValue = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

        try
        {
            return await this.hashManager.make(randomValue);
        }
        catch (hashingFailure)
        {
            // Forgotten, so the next sign-in tries again rather than
            // being handed this failure for the life of the process.
            this.pendingHash = null;

            throw hashingFailure;
        }
    }
}
