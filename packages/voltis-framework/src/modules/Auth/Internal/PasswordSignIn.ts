import { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import type { DecoyPasswordHash } from "@voltis/modules/Auth/Internal/DecoyPasswordHash";
import { EmailAddressRule } from "@voltis/modules/Auth/Internal/EmailAddressRule";
import type { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import type { PasswordCheckOutcome } from "@voltis/modules/Auth/Types/PasswordCheckOutcome";
import type { UserCredentials } from "@voltis/modules/Auth/Types/UserCredentials";
import type { HashManager } from "@voltis/modules/Hashing/HashManager";

/**
 * Checks an address and a password, for a sign-in.
 *
 * - **A failed check has one cost.** An address nobody has, a wrong
 *   password, an account with no password and a stored hash that cannot
 *   be read each run exactly one hash verification: against the user's
 *   hash where there is one to check, and against the decoy otherwise.
 * - **The decoy is awaited before the address is looked up,** so the
 *   first sign-in of a process, which makes it, takes as long for an
 *   unknown address as for a known one.
 * - **A hash made with outdated settings is replaced** once its
 *   password has matched, guarded by the hash that was just verified,
 *   so a password set a moment before is never overwritten. That
 *   sign-in takes a little longer, which nothing can avoid.
 * - **The count is read with the hash,** in one statement, so the
 *   session is established under the count that belonged to the
 *   password that was checked.
 */
export class PasswordSignIn
{
    public static readonly displayName: string = "PasswordSignIn";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly hashManager: HashManager,
        private readonly decoyHash: DecoyPasswordHash
    ) {}

    public async check(emailInput: unknown, passwordInput: unknown): Promise<PasswordCheckOutcome>
    {
        const usersTable = this.configuredAuth.usersTable("context.auth.authenticate()");
        const decoyHash = await this.decoyHash.hash();
        const emailAddress = EmailAddressRule.normalise(emailInput);
        const credentials = emailAddress === null ? null : await usersTable.credentialsByEmail(emailAddress);

        // Text that is not well-formed has no UTF-8 form of its own, so
        // it is no user's password. It is still checked, as the empty
        // text, so that it costs what any other wrong password costs.
        const password = typeof passwordInput === "string" && passwordInput.isWellFormed() ? passwordInput : null;
        const checkedHash = PasswordSignIn.hashToCheck(credentials, this.hashManager);

        if (credentials === null || checkedHash.failureReason !== null || password === null)
        {
            await this.hashManager.verify(password ?? "", checkedHash.hash ?? decoyHash);

            return {
                outcome: "failed",
                reason: checkedHash.failureReason ?? SignInFailureReason.WrongPassword,
                userId: credentials === null ? null : credentials.id,
                emailAddress: emailAddress,
            };
        }

        if (await this.hashManager.verify(password, checkedHash.hash) === false)
        {
            return {
                outcome: "failed",
                reason: SignInFailureReason.WrongPassword,
                userId: credentials.id,
                emailAddress: emailAddress,
            };
        }

        await this.replaceOutdatedHash(usersTable, credentials, checkedHash.hash, password);

        return {
            outcome: "matched",
            userId: credentials.id,
            sessionsInvalidatedCount: credentials.sessionsInvalidatedCount,
        };
    }

    /**
     * The stored hash a password can be checked against, or why there
     * is none: no user, no password, or a hash the hashing module
     * cannot read, which `verify()` would answer at once, with no work.
     */
    private static hashToCheck(
        credentials: UserCredentials | null,
        hashManager: HashManager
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

        if (hashManager.inspect(credentials.passwordHash).ok === false)
        {
            return { hash: null, failureReason: SignInFailureReason.UnreadableHash };
        }

        return { hash: credentials.passwordHash, failureReason: null };
    }

    private async replaceOutdatedHash(
        usersTable: UsersTable,
        credentials: UserCredentials,
        verifiedHash: string,
        password: string
    ): Promise<void>
    {
        if (this.hashManager.needsRehash(verifiedHash) === false)
        {
            return;
        }

        await usersTable.replacePasswordHash(credentials.id, verifiedHash, await this.hashManager.make(password));
    }
}
