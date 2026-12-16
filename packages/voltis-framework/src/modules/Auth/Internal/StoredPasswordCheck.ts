import { SignInFailureReason } from "#voltis/modules/Auth/Enums/SignInFailureReason";
import type { DecoyPasswordHash } from "#voltis/modules/Auth/Internal/DecoyPasswordHash";
import type { StoredPasswordCheckOutcome } from "#voltis/modules/Auth/Types/StoredPasswordCheckOutcome";
import type { UserCredentials } from "#voltis/modules/Auth/Types/UserCredentials";
import type { HashManager } from "#voltis/modules/Hashing/HashManager";

/**
 * Checks a password against a user's stored hash: for a sign-in, for a
 * change of password, and for `Passwords.verify()`.
 *
 * - **Every check has one cost.** No user, an account with no password,
 *   a stored hash that cannot be read and a wrong password each run
 *   exactly one hash verification: against the user's hash where there
 *   is one to check, and against the decoy otherwise. The time a check
 *   takes therefore says nothing about which it was.
 * - **Text that is not well-formed is no user's password.** It has no
 *   UTF-8 form of its own, and is still checked, as the empty text, so
 *   that it costs what any other wrong password costs.
 */
export class StoredPasswordCheck
{
    public static readonly displayName: string = "StoredPasswordCheck";

    public constructor(
        private readonly hashManager: HashManager,
        private readonly decoyHash: DecoyPasswordHash
    ) {}

    /**
     * Makes the decoy hash when the process has none yet. A caller
     * awaits this before it looks its user up, so the first check of a
     * process, which makes the decoy, takes as long when there is no
     * user as when there is one.
     */
    public async makeDecoyReady(): Promise<void>
    {
        await this.decoyHash.hash();
    }

    /**
     * Checks `passwordInput` against the credentials read for a user,
     * and runs exactly one hash verification whatever the outcome.
     *
     * When there is nothing real to check, the check still runs that one
     * verification, and then fails, so it takes the time a wrong
     * password takes:
     *
     * - with no hash to check against (no user, an account with no
     *   password, or a stored hash that cannot be read), the password
     *   is verified against the decoy;
     * - with a hash, and a password that is not text a password can be,
     *   the empty text is verified against the user's own hash.
     */
    public async run(credentials: UserCredentials | null, passwordInput: unknown): Promise<StoredPasswordCheckOutcome>
    {
        const password = StoredPasswordCheck.checkablePasswordOf(passwordInput);
        const storedHash = this.hashToCheck(credentials);

        if (storedHash.failureReason !== null)
        {
            return await this.failAfterVerifyingAgainstDecoy(password, storedHash.failureReason);
        }

        if (password === null)
        {
            return await this.failAfterVerifyingAgainstStoredHash(storedHash.hash);
        }

        if (await this.hashManager.verify(password, storedHash.hash) === false)
        {
            return { outcome: "failed", reason: SignInFailureReason.WrongPassword };
        }

        return { outcome: "matched", password: password, verifiedHash: storedHash.hash };
    }

    /**
     * Fails a check that has no real hash to check, after verifying the
     * password against the decoy, so the failure costs what a wrong
     * password costs. The decoy's answer is thrown away, so it can sign
     * nobody in.
     */
    private async failAfterVerifyingAgainstDecoy(
        password: string | null,
        reason: SignInFailureReason
    ): Promise<StoredPasswordCheckOutcome>
    {
        await this.hashManager.verify(password ?? "", await this.decoyHash.hash());

        return { outcome: "failed", reason: reason };
    }

    /**
     * Fails a check whose password is not text a password can be, after
     * verifying the empty text against the user's own hash, so the
     * failure costs what a wrong password costs. The answer is thrown
     * away.
     */
    private async failAfterVerifyingAgainstStoredHash(storedHash: string): Promise<StoredPasswordCheckOutcome>
    {
        await this.hashManager.verify("", storedHash);

        return { outcome: "failed", reason: SignInFailureReason.WrongPassword };
    }

    /**
     * The password as it was given, when it is text a password can be,
     * or `null`: for a value that is not text, and for text that is not
     * well-formed, which has no UTF-8 form of its own and so is no
     * user's password.
     */
    private static checkablePasswordOf(passwordInput: unknown): string | null
    {
        return typeof passwordInput === "string" && passwordInput.isWellFormed() ? passwordInput : null;
    }

    /**
     * The stored hash a password can be checked against, or why there
     * is none: no user, no password, or a hash the hashing module
     * cannot read, which `verify()` would answer at once, with no work.
     */
    private hashToCheck(
        credentials: UserCredentials | null
    ): { readonly hash: string; readonly failureReason: null } | { readonly hash: null; readonly failureReason: SignInFailureReason }
    {
        if (credentials === null)
        {
            return { hash: null, failureReason: SignInFailureReason.UnknownAddress };
        }

        if (credentials.passwordHash === null)
        {
            return { hash: null, failureReason: SignInFailureReason.NoPassword };
        }

        if (this.hashManager.inspect(credentials.passwordHash).ok === false)
        {
            return { hash: null, failureReason: SignInFailureReason.UnreadableHash };
        }

        return { hash: credentials.passwordHash, failureReason: null };
    }
}
