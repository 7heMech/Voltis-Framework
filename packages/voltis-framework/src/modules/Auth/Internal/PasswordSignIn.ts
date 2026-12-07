import { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { EmailAddressRule } from "@voltis/modules/Auth/Internal/EmailAddressRule";
import type { StoredPasswordCheck } from "@voltis/modules/Auth/Internal/StoredPasswordCheck";
import type { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import type { PasswordCheckOutcome } from "@voltis/modules/Auth/Types/PasswordCheckOutcome";
import type { UserCredentials } from "@voltis/modules/Auth/Types/UserCredentials";
import type { HashManager } from "@voltis/modules/Hashing/HashManager";

/**
 * Checks an address and a password, for a sign-in.
 *
 * - **A failed check has one cost.** An address nobody has, a wrong
 *   password, an account with no password and a stored hash that cannot
 *   be read each run exactly one hash verification
 *   (`StoredPasswordCheck`).
 * - **The decoy is awaited before the address is looked up,** so the
 *   first sign-in of a process, which makes it, takes as long for an
 *   unknown address as for a known one.
 * - **A hash made with outdated settings is replaced** once its
 *   password has matched, guarded by the hash that was just verified,
 *   so a password set a moment before is never overwritten. That
 *   sign-in takes a little longer, which nothing can avoid.
 * - **The sessions-invalidated stamp is read with the hash,** in one
 *   statement, so the session is established under the stamp that
 *   belonged to the password that was checked.
 */
export class PasswordSignIn
{
    public static readonly displayName: string = "PasswordSignIn";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly hashManager: HashManager,
        private readonly passwordCheck: StoredPasswordCheck
    ) {}

    public async check(emailInput: unknown, passwordInput: unknown): Promise<PasswordCheckOutcome>
    {
        const usersTable = this.configuredAuth.usersTable("context.auth.authenticate()");

        await this.passwordCheck.makeDecoyReady();

        const emailAddress = EmailAddressRule.normalise(emailInput);
        const credentials = emailAddress === null ? null : await usersTable.credentialsByEmail(emailAddress);
        const check = await this.passwordCheck.run(credentials, passwordInput);

        if (check.outcome === "failed" || credentials === null)
        {
            return {
                outcome: "failed",
                reason: check.outcome === "failed" ? check.reason : SignInFailureReason.UnknownAddress,
                userId: credentials === null ? null : credentials.id,
                emailAddress: emailAddress,
            };
        }

        await this.replaceOutdatedHash(usersTable, credentials, check.verifiedHash, check.password);

        return {
            outcome: "matched",
            userId: credentials.id,
            sessionsInvalidatedStamp: credentials.sessionsInvalidatedStamp,
        };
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
