import type { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { AuthLinkKind } from "@voltis/modules/Auth/Enums/AuthLinkKind";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthMailHandOverOutcome } from "@voltis/modules/Auth/Enums/AuthMailHandOverOutcome";
import { FirstPasswordLinkOutcome } from "@voltis/modules/Auth/Enums/FirstPasswordLinkOutcome";
import { PasswordChangeReason } from "@voltis/modules/Auth/Enums/PasswordChangeReason";
import { UserNotFoundError } from "@voltis/modules/Auth/Errors/UserNotFoundError";
import { EmailVerifiedEvent } from "@voltis/modules/Auth/Events/EmailVerifiedEvent";
import { PasswordChangedEvent } from "@voltis/modules/Auth/Events/PasswordChangedEvent";
import { IncorrectPasswordException } from "@voltis/modules/Auth/Exceptions/IncorrectPasswordException";
import { InvalidResetLinkException } from "@voltis/modules/Auth/Exceptions/InvalidResetLinkException";
import { AuthCallInput } from "@voltis/modules/Auth/Internal/AuthCallInput";
import type { AuthMailOutbox } from "@voltis/modules/Auth/Internal/AuthMailOutbox";
import type { AuthTransactionGate } from "@voltis/modules/Auth/Internal/AuthTransactionGate";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { EmailAddressRule } from "@voltis/modules/Auth/Internal/EmailAddressRule";
import type { StoredPasswordCheck } from "@voltis/modules/Auth/Internal/StoredPasswordCheck";
import type { UserSessionRevoker } from "@voltis/modules/Auth/Internal/UserSessionRevoker";
import type { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import type { AuthLinkStore } from "@voltis/modules/Auth/Links/AuthLinkStore";
import { AuthLinkTokenFormat } from "@voltis/modules/Auth/Links/AuthLinkTokenFormat";
import type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
import type { FirstPasswordLinkReport } from "@voltis/modules/Auth/Types/FirstPasswordLinkReport";
import type { LockedUserRow } from "@voltis/modules/Auth/Types/LockedUserRow";
import type { ResetPasswordInput } from "@voltis/modules/Auth/Types/ResetPasswordInput";
import type { SetPasswordOptions } from "@voltis/modules/Auth/Types/SetPasswordOptions";
import type { StoredPasswordChange } from "@voltis/modules/Auth/Types/StoredPasswordChange";
import type { HashManager } from "@voltis/modules/Hashing/HashManager";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
import type { VerificationCodeStore } from "@voltis/modules/Auth/Codes/VerificationCodeStore";

/**
 * Passwords, behind the `Passwords` facade and the `passwords()`
 * helper, and injectable by its type: the reset link and the
 * first-password link, and the calls that set and check a password.
 *
 * - **A request for a reset link answers the same for every address,**
 *   whether or not it has an account, and when the email could not be
 *   queued or sent.
 * - **A link works once, for the address it was mailed to.** `reset()`
 *   uses it, under a lock on the user's row.
 * - **A new password ends the sessions made under the old one.** The
 *   user's sessions-invalidated stamp is replaced in the statement
 *   that writes the hash, so a session stops working at its next
 *   request whether or not deleting it succeeded. A call that is told
 *   to keep the sessions leaves the stamp as it is.
 * - **A reset proves the mailbox.** On an account whose address was
 *   never verified it marks the address verified and always ends every
 *   session, whatever the call was told: whoever made the account may
 *   not be the address's owner.
 * - **Setting a password deletes the user's outstanding reset links and
 *   magic links.**
 * - **A call that writes is refused inside a database transaction,**
 *   with `AuthInTransactionError`: the sessions it ends stay ended
 *   whether or not that transaction commits.
 *
 * It holds settings and nothing about any request or any user.
 */
export class PasswordManager
{
    public static readonly displayName: string = "PasswordManager";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly hashManager: HashManager,
        private readonly passwordCheck: StoredPasswordCheck,
        private readonly transactionGate: AuthTransactionGate,
        private readonly linkStore: AuthLinkStore,
        private readonly codeStore: VerificationCodeStore,
        private readonly mailOutbox: AuthMailOutbox,
        private readonly sessionRevoker: UserSessionRevoker,
        private readonly settings: AuthSettings
    ) {}

    /**
     * Sends a password reset link to the user with this address, and
     * resolves with nothing, for every address: one with no account,
     * one that was sent a link less than `auth.passwords.resendAfter`
     * ago, and one whose email could not be queued or sent all answer
     * the same.
     */
    public async sendResetLink(emailAddress: string): Promise<void>
    {
        const call = "Passwords.sendResetLink()";
        const usersTable = this.configuredAuth.usersTable(call);

        // Decided before the address is looked up, so a refusal says
        // nothing about whether it has an account.
        await this.mailOutbox.requireSendable(call, AuthMailKind.PasswordReset);

        const normalisedAddress = EmailAddressRule.normalise(emailAddress);
        const storedRow = normalisedAddress === null ? null : await usersTable.findByEmail(normalisedAddress);

        if (storedRow === null)
        {
            return;
        }

        const userId = storedRow["id"] as SessionUserId;

        if (await this.linkStore.wasIssuedWithin(AuthLinkKind.PasswordReset, userId, this.settings.resetLinkResendAfterMs))
        {
            return;
        }

        await this.mailOutbox.handOverWithOneAnswer({ kind: AuthMailKind.PasswordReset, userId: userId });
    }

    /**
     * Sends a first-password link to an account that was made with no
     * password, and answers what it did. It is for the app's own code,
     * such as an admin page or a command: no visitor's form should
     * reach it. The link lasts `auth.passwords.firstPasswordLinkExpiry`
     * and is used by `reset()`, as a reset link is.
     *
     * The answer's `outcome` is `send-failed` when the email was sent
     * inside this call and the mailer could not send it, with the
     * `error` that says why. A user who does not exist throws
     * `UserNotFoundError`, and an email that could not be queued is
     * thrown.
     */
    public async sendFirstPasswordLink(userId: AuthUserId): Promise<FirstPasswordLinkReport>
    {
        const call = "Passwords.sendFirstPasswordLink()";
        const usersTable = this.configuredAuth.usersTable(call);

        await this.mailOutbox.requireSendable(call, AuthMailKind.FirstPassword);

        const credentials = usersTable.isReadableId(userId) ? await usersTable.credentialsById(userId) : null;

        if (credentials === null)
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        if (credentials.passwordHash !== null)
        {
            return { outcome: FirstPasswordLinkOutcome.AlreadyHasPassword };
        }

        if (await this.linkStore.wasIssuedWithin(AuthLinkKind.PasswordReset, credentials.id, this.settings.resetLinkResendAfterMs))
        {
            return { outcome: FirstPasswordLinkOutcome.TooSoon };
        }

        const handOver = await this.mailOutbox.handOver({ kind: AuthMailKind.FirstPassword, userId: credentials.id });

        switch (handOver.outcome)
        {
            case AuthMailHandOverOutcome.TooSoon:
                return { outcome: FirstPasswordLinkOutcome.TooSoon };
            case AuthMailHandOverOutcome.AlreadyHasPassword:
                return { outcome: FirstPasswordLinkOutcome.AlreadyHasPassword };
            case AuthMailHandOverOutcome.UserGone:
                throw new UserNotFoundError(await usersTable.findByIdStatementText());
            case AuthMailHandOverOutcome.SendFailed:
                return { outcome: FirstPasswordLinkOutcome.SendFailed, error: handOver.error };
            default:
                return { outcome: FirstPasswordLinkOutcome.Requested };
        }
    }

    /**
     * Sets a new password with the token a reset link, or a
     * first-password link, carried. The link is used up, the user's
     * other links are deleted, and by default the user is signed out
     * everywhere. It does not sign the user in.
     *
     * A token that sets no password throws `InvalidResetLinkException`,
     * with one message whatever the reason.
     */
    public async reset(input: ResetPasswordInput, options?: SetPasswordOptions): Promise<void>
    {
        const call = "Passwords.reset()";
        const usersTable = this.configuredAuth.usersTable(call);

        await this.transactionGate.requireOutsideTransaction(call);

        const invalidatesSessions = AuthCallInput.readBooleanOption(call, options, "invalidateSessions", true);
        const newPassword = AuthCallInput.readNewPassword(call, AuthCallInput.ownValueOf(input, "password"));
        const tokenHash = AuthLinkTokenFormat.hashOfCandidate(AuthCallInput.ownValueOf(input, "token"));
        const linkUserId = tokenHash === null ? null : await this.linkStore.findUserIdOfUsableLink(AuthLinkKind.PasswordReset, tokenHash);

        if (tokenHash === null || linkUserId === null)
        {
            throw new InvalidResetLinkException();
        }

        // Hashed before the user's row is locked, since hashing takes a
        // moment the lock should not be held for. The link is used
        // under the lock, by the statement that deletes it.
        const newHash = await this.hashManager.make(newPassword);
        const storedChange = await usersTable.lockRow(linkUserId, async (lockedUser) =>
        {
            if (lockedUser === null || await this.linkStore.use(lockedUser, AuthLinkKind.PasswordReset, tokenHash) === false)
            {
                return null;
            }

            // Nobody has yet proved they own a never-verified address,
            // so whoever made the account may not be its owner: every
            // session ends, and the reset is what proves the mailbox.
            const wasNeverVerified = lockedUser.emailVerifiedAt === null;

            return await this.storeNewHash(usersTable, lockedUser, newHash, {
                endsSessions: invalidatesSessions || wasNeverVerified,
                marksEmailVerified: wasNeverVerified,
            });
        });

        if (storedChange === null)
        {
            throw new InvalidResetLinkException();
        }

        await this.signOutAndReportChanged(storedChange, PasswordChangeReason.Reset);
    }

    /**
     * Sets a user's password, with no link and no check of the old one:
     * for the app's own code, such as a command or an admin page. The
     * user's reset links and magic links are deleted, and by default
     * the user is signed out everywhere.
     *
     * A user who does not exist throws `UserNotFoundError`.
     */
    public async set(userId: AuthUserId, password: string, options?: SetPasswordOptions): Promise<void>
    {
        const call = "Passwords.set()";
        const usersTable = this.configuredAuth.usersTable(call);

        await this.transactionGate.requireOutsideTransaction(call);

        const invalidatesSessions = AuthCallInput.readBooleanOption(call, options, "invalidateSessions", true);
        const newHash = await this.hashManager.make(AuthCallInput.readNewPassword(call, password));
        const storedChange = await usersTable.lockRow(userId, async (lockedUser) =>
        {
            return lockedUser === null
                ? null
                : await this.storeNewHash(usersTable, lockedUser, newHash, { endsSessions: invalidatesSessions, marksEmailVerified: false });
        });

        if (storedChange === null)
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        await this.signOutAndReportChanged(storedChange, PasswordChangeReason.Set);
    }

    /**
     * Whether `password` is the user's. It runs one hash verification
     * whether or not the user exists and has a password, so the time it
     * takes says nothing about either.
     */
    public async verify(userId: AuthUserId, password: string): Promise<boolean>
    {
        const usersTable = this.configuredAuth.usersTable("Passwords.verify()");

        await this.passwordCheck.makeDecoyReady();

        const credentials = usersTable.isReadableId(userId) ? await usersTable.credentialsById(userId) : null;

        return (await this.passwordCheck.run(credentials, password)).outcome === "matched";
    }

    /**
     * Changes a signed-in user's password, for
     * `context.auth.changePassword()`: it checks the current password,
     * then writes the new hash, guarded by the hash that was just
     * verified, with the user's links deleted in the same transaction.
     * Answers the user's sessions-invalidated stamp as the write left
     * it, which is a new one when `endsOtherSessions` is set.
     *
     * A current password that is not the user's throws
     * `IncorrectPasswordException`, and so does a password that another
     * request changed between the check and the write.
     */
    public async changePasswordOf(userId: SessionUserId, input: unknown, endsOtherSessions: boolean): Promise<string>
    {
        const call = "context.auth.changePassword()";
        const usersTable = this.configuredAuth.usersTable(call);
        const newPassword = AuthCallInput.readNewPassword(call, AuthCallInput.ownValueOf(input, "password"));

        await this.passwordCheck.makeDecoyReady();

        const credentials = await usersTable.credentialsById(userId);
        const currentPasswordCheck = await this.passwordCheck.run(credentials, AuthCallInput.ownValueOf(input, "currentPassword"));

        if (currentPasswordCheck.outcome === "failed")
        {
            throw new IncorrectPasswordException();
        }

        const newHash = await this.hashManager.make(newPassword);
        const linkStore = this.linkStore;
        const sessionsInvalidatedStamp = await usersTable.transaction(async function(): Promise<string | null>
        {
            const stampAfterChange = await usersTable.changePasswordHash(
                userId,
                currentPasswordCheck.verifiedHash,
                newHash,
                endsOtherSessions
            );

            if (stampAfterChange !== null)
            {
                await linkStore.deleteEveryLinkOf(userId);
            }

            return stampAfterChange;
        });

        if (sessionsInvalidatedStamp === null)
        {
            throw new IncorrectPasswordException();
        }

        return sessionsInvalidatedStamp;
    }

    /**
     * Writes a new hash on a locked user's row and deletes the user's
     * reset links and magic links, inside the transaction that holds
     * the lock. A change of email address the user had waiting is
     * deleted with them: a password set through a link, or by the
     * app's own code, is how an account is taken back, and it must
     * leave no change waiting that someone else asked for.
     */
    private async storeNewHash(
        usersTable: UsersTable,
        lockedUser: LockedUserRow,
        newHash: string,
        change: { readonly endsSessions: boolean; readonly marksEmailVerified: boolean }
    ): Promise<StoredPasswordChange>
    {
        const sessionsInvalidatedStamp = await usersTable.updatePasswordHash(lockedUser, newHash, {
            replacesSessionsInvalidatedStamp: change.endsSessions,
            marksEmailVerified: change.marksEmailVerified,
        });

        await this.linkStore.deleteEveryLinkOf(lockedUser.id);
        await this.codeStore.deleteAddressChangeOf(lockedUser.id);

        return {
            userId: lockedUser.id,
            sessionsInvalidatedStamp: sessionsInvalidatedStamp,
            endedSessions: change.endsSessions,
            verifiedEmail: change.marksEmailVerified,
        };
    }

    /**
     * What follows a new password that stands: the user's sessions are
     * revoked when the change ends them, then the events are
     * dispatched, whether or not the revocation succeeded, since the
     * password is changed either way.
     */
    private async signOutAndReportChanged(storedChange: StoredPasswordChange, reason: PasswordChangeReason): Promise<void>
    {
        const userId = storedChange.userId;

        await this.sessionRevoker.revokeThenDispatch({
            userId: userId,
            revocation: storedChange.endedSessions
                ? {
                    kind: "revoke",
                    revokeSessions: async () => await this.sessionRevoker.revokeEverySessionOf(userId),
                    failureMessage: "A user's password was changed, and their sessions could not be revoked. Each stops " +
                        "working at its next request, when its sessions-invalidated stamp is found not to be the user's, and " +
                        "an open stream of theirs is ended at the next recheck of open streams. With " +
                        "auth.streams.recheckInterval set to null there is no recheck, and such a stream stays open " +
                        "until its client disconnects.",
                }
                : { kind: "none" },
            events: [
                new PasswordChangedEvent(userId, reason, storedChange.endedSessions),
                ...(storedChange.verifiedEmail ? [new EmailVerifiedEvent(userId)] : []),
            ],
        });
    }
}
