import type { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { VerificationCodeFormat } from "#voltis/modules/Auth/Codes/VerificationCodeFormat";
import type { VerificationCodeStore } from "#voltis/modules/Auth/Codes/VerificationCodeStore";
import { AuthMailHandOverOutcome } from "#voltis/modules/Auth/Enums/AuthMailHandOverOutcome";
import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { EmailChangeRequestOutcome } from "#voltis/modules/Auth/Enums/EmailChangeRequestOutcome";
import { EmailChangeResendOutcome } from "#voltis/modules/Auth/Enums/EmailChangeResendOutcome";
import { UserNotFoundError } from "#voltis/modules/Auth/Errors/UserNotFoundError";
import { EmailChangeRequestedEvent } from "#voltis/modules/Auth/Events/EmailChangeRequestedEvent";
import { EmailTakenException } from "#voltis/modules/Auth/Exceptions/EmailTakenException";
import { EmailUnchangedException } from "#voltis/modules/Auth/Exceptions/EmailUnchangedException";
import { IncorrectPasswordException } from "#voltis/modules/Auth/Exceptions/IncorrectPasswordException";
import { InvalidVerificationCodeException } from "#voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import { AuthCallInput } from "#voltis/modules/Auth/Internal/AuthCallInput";
import type { AuthMailOutbox } from "#voltis/modules/Auth/Internal/AuthMailOutbox";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import type { StoredPasswordCheck } from "#voltis/modules/Auth/Internal/StoredPasswordCheck";
import { UserSnapshot } from "#voltis/modules/Auth/Internal/UserSnapshot";
import type { UsersTable } from "#voltis/modules/Auth/Internal/UsersTable";
import type { AuthLinkStore } from "#voltis/modules/Auth/Links/AuthLinkStore";
import type { AuthMailHandOverReport } from "#voltis/modules/Auth/Types/AuthMailHandOverReport";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { EmailChangeRequestReport } from "#voltis/modules/Auth/Types/EmailChangeRequestReport";
import type { EmailChangeResendReport } from "#voltis/modules/Auth/Types/EmailChangeResendReport";
import type { LockedUserRow } from "#voltis/modules/Auth/Types/LockedUserRow";
import type { PendingAddressChangeSaveOutcome } from "#voltis/modules/Auth/Types/PendingAddressChangeSaveOutcome";
import type { PendingEmailChange } from "#voltis/modules/Auth/Types/PendingEmailChange";
import type { StoredEmailChange } from "#voltis/modules/Auth/Types/StoredEmailChange";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import type { FrameworkEventDispatcher } from "#voltis/modules/Events/FrameworkEventDispatcher";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/** What asking for a new code for a waiting change came to, decided under the lock on the user's row. */
type NewCodeRequest =
    | { readonly outcome: "awaiting-code" }
    | { readonly outcome: "user-gone" }
    | { readonly outcome: "nothing-pending" }
    | { readonly outcome: "too-soon" }
    | { readonly outcome: "email-taken" };

/**
 * What saving a requested change came to, under the lock on the
 * user's row, with the address the row held under that lock.
 */
type PendingChangeSave =
    | { readonly outcome: "user-gone" }
    | { readonly outcome: PendingAddressChangeSaveOutcome; readonly currentEmailAddress: string };

/** What checking a typed code and writing the change came to, once the transaction that did both has ended. */
type ConfirmationAttempt =
    | { readonly outcome: "changed"; readonly change: StoredEmailChange }
    | { readonly outcome: "user-gone" }
    | { readonly outcome: "wrong-code" }
    | { readonly outcome: "new-code-needed" }
    | { readonly outcome: "email-taken" };

/** What replacing a user's address at once came to, once its transaction has ended. */
type Replacement =
    | { readonly outcome: "changed"; readonly change: StoredEmailChange }
    | { readonly outcome: "user-gone" }
    | { readonly outcome: "unchanged" }
    | { readonly outcome: "email-taken" };

/**
 * Changes a user's email address: the person's own change, which waits
 * until they prove the new address, and the change the app's own code
 * makes at once. `context.auth` and `Auth.changeEmail()` work through
 * it, and each does its own part around it: what is refused before
 * anything is read, and the sessions and the event that follow a
 * change.
 *
 * - **The address in use changes only once the new one is proven.**
 *   Asking for a change checks the current password and writes the
 *   change to wait: a row of the verification codes table that holds
 *   the new address. Whatever sends its email gives it a code. The
 *   address is written when that code is typed in, already verified.
 * - **A change that waits changes nothing about the account,** and is
 *   kept for `auth.emailChange.pendingExpiry` from when its newest code
 *   was asked for. Until then the person can read it, have a new code
 *   sent to the same address, or cancel it, and neither of the last
 *   two asks for the password again: it was checked when the change
 *   was asked for, and a new code goes only to the address chosen
 *   then.
 * - **One account is sent one code for a change of address per
 *   `auth.verification.resendAfter`,** whichever address it is to. A
 *   code that has had its last wrong try and a change that was
 *   cancelled both still count towards that wait.
 * - **A change whose email could not be sent is kept, to say so.** Its
 *   code reads as `send-failed`, whether the send failed inside the
 *   call or in a queue worker, so a page can tell the person and offer
 *   to send the code again straight away: a send that failed does not
 *   count towards that wait.
 * - **The address, its verified state and a new sessions-invalidated
 *   stamp are written in one statement,** with the user's links and
 *   codes deleted in the same transaction, so a link mailed to the old
 *   address no longer works.
 *
 * It holds settings and nothing about any request or any user. No log
 * record it writes holds an address or a code.
 */
export class EmailAddressChange
{
    public static readonly displayName: string = "EmailAddressChange";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly passwordCheck: StoredPasswordCheck,
        private readonly codeStore: VerificationCodeStore,
        private readonly linkStore: AuthLinkStore,
        private readonly mailOutbox: AuthMailOutbox,
        private readonly frameworkEvents: FrameworkEventDispatcher,
        private readonly settings: AuthSettings
    ) {}

    /**
     * Refuses `call` when the code's email or the notice could not be
     * sent from where the call is made: the app named no mail class for
     * one of them, or an email would be sent inside a database
     * transaction. A caller asks this before anything is read.
     */
    public async requireBothEmailsSendable(call: string): Promise<void>
    {
        await this.mailOutbox.requireSendable(call, AuthMailKind.EmailChangeCode);
        await this.mailOutbox.requireSendable(call, AuthMailKind.EmailChangeNotice);
    }

    /**
     * Refuses `call` when the notice of a changed address could not be
     * sent from where the call is made, as `requireBothEmailsSendable()`
     * does for both emails.
     */
    public async requireNoticeSendable(call: string): Promise<void>
    {
        await this.mailOutbox.requireSendable(call, AuthMailKind.EmailChangeNotice);
    }

    /**
     * Writes the change a signed-in user asked for, to wait for its
     * code, and has the code sent to the new address. It takes the
     * place of a change of theirs that was waiting.
     *
     * In this order: the new address is judged; one that is already
     * theirs throws `EmailUnchangedException`; the current password is
     * verified, once, and one that is not theirs throws
     * `IncorrectPasswordException`, as an account with no password
     * does; an address another account has throws
     * `EmailTakenException`. The password is checked before the
     * address is looked up, so only the account's owner learns whether
     * an address is taken.
     *
     * Once the change is saved and its code's email handed on,
     * `EmailChangeRequestedEvent` is dispatched, whether or not that
     * email could then be sent. A request answered `too-soon` saved
     * nothing, and dispatches nothing.
     */
    public async request(userId: SessionUserId, input: unknown): Promise<EmailChangeRequestReport>
    {
        const call = "context.auth.requestEmailChange()";
        const usersTable = this.configuredAuth.usersTable(call);
        const newEmailAddress = AuthCallInput.readNewEmailAddress(call, AuthCallInput.ownValueOf(input, "email"));

        await this.passwordCheck.makeDecoyReady();

        const storedRow = await usersTable.findById(userId);

        if (storedRow === null)
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        if (EmailAddressChange.isSameAddress(storedRow["email"], newEmailAddress))
        {
            throw new EmailUnchangedException();
        }

        const currentPasswordCheck = await this.passwordCheck.run(
            await usersTable.credentialsById(userId),
            AuthCallInput.ownValueOf(input, "currentPassword")
        );

        if (currentPasswordCheck.outcome === "failed")
        {
            throw new IncorrectPasswordException();
        }

        if (await usersTable.isEmailHeldByAnotherUser(userId, newEmailAddress))
        {
            throw new EmailTakenException();
        }

        const codeStore = this.codeStore;
        const resendAfterMs = this.settings.verificationResendAfterMs;
        const save = await usersTable.lockRow(userId, async function(lockedUser): Promise<PendingChangeSave>
        {
            if (lockedUser === null)
            {
                return { outcome: "user-gone" };
            }

            return {
                outcome: await codeStore.savePendingAddressChange(lockedUser, newEmailAddress, resendAfterMs),
                currentEmailAddress: lockedUser.emailAddress,
            };
        });

        if (save.outcome === "user-gone")
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        if (save.outcome === "too-soon")
        {
            return { outcome: EmailChangeRequestOutcome.TooSoon };
        }

        const report = await this.handCodeEmailOver(userId, usersTable);

        await this.frameworkEvents.dispatch(new EmailChangeRequestedEvent(userId, save.currentEmailAddress, newEmailAddress));

        return report;
    }

    /**
     * Has a new code sent to the address the user's waiting change is
     * to, in place of the code it had. It asks for no password. An
     * address another account has taken since the change was asked for
     * throws `EmailTakenException`, and the change is left waiting.
     */
    public async resendCode(userId: SessionUserId): Promise<EmailChangeResendReport>
    {
        const call = "context.auth.resendEmailChangeCode()";
        const usersTable = this.configuredAuth.usersTable(call);
        const codeStore = this.codeStore;
        const settings = this.settings;

        // The outcome is returned, never thrown, from inside the
        // transaction, and nothing is written but on the last path.
        const newCodeRequest = await usersTable.lockRow(userId, async function(lockedUser): Promise<NewCodeRequest>
        {
            if (lockedUser === null)
            {
                return { outcome: "user-gone" };
            }

            const waitingChange = await codeStore.findWaitingAddressChange(
                lockedUser.id,
                settings.emailChangePendingExpiryMs,
                settings.verificationMaxAttempts
            );

            if (waitingChange === null)
            {
                return { outcome: "nothing-pending" };
            }

            if (await codeStore.wasAddressChangeCodeAskedForWithin(lockedUser.id, settings.verificationResendAfterMs))
            {
                return { outcome: "too-soon" };
            }

            if (await usersTable.isEmailHeldByAnotherUser(lockedUser.id, waitingChange.emailAddress))
            {
                return { outcome: "email-taken" };
            }

            await codeStore.renewAddressChange(lockedUser, waitingChange);

            return { outcome: "awaiting-code" };
        });

        switch (newCodeRequest.outcome)
        {
            case "user-gone":
                throw new UserNotFoundError(await usersTable.findByIdStatementText());
            case "nothing-pending":
                return { outcome: EmailChangeResendOutcome.NothingPending };
            case "too-soon":
                return { outcome: EmailChangeResendOutcome.TooSoon };
            case "email-taken":
                throw new EmailTakenException();
            case "awaiting-code":
                return await this.handCodeEmailOver(userId, usersTable);
        }
    }

    /**
     * Cancels the user's waiting change, and does nothing when none
     * waits. What is left of it still counts towards the wait for the
     * next code for a change of address
     * (`auth.verification.resendAfter`).
     */
    public async cancel(userId: SessionUserId): Promise<void>
    {
        const usersTable = this.configuredAuth.usersTable("context.auth.cancelEmailChange()");
        const codeStore = this.codeStore;

        await usersTable.lockRow(userId, async function(lockedUser): Promise<void>
        {
            if (lockedUser !== null)
            {
                await codeStore.cancelAddressChangeOf(lockedUser.id);
            }
        });
    }

    /**
     * Reads the change of email address the user has asked for and not
     * yet confirmed, for `context.auth.pendingEmailChange()` to hand an
     * account page. A user has at most one: the address they asked to
     * move to, which a code mailed there confirms.
     *
     * The answer holds that address, how its code stands (being sent,
     * usable, no longer usable, or never sent because its email
     * failed), when the code stops working, and when the change itself
     * is dropped. It is `null` when the user has not asked for a change,
     * and when the change was confirmed, cancelled or removed, as a
     * password reset removes it. It is also `null` when the change's
     * newest code was asked for more than
     * `auth.emailChange.pendingExpiry` ago.
     */
    public async findPendingChange(userId: SessionUserId): Promise<PendingEmailChange | null>
    {
        const waitingChange = await this.codeStore.findWaitingAddressChange(
            userId,
            this.settings.emailChangePendingExpiryMs,
            this.settings.verificationMaxAttempts
        );

        if (waitingChange === null)
        {
            return null;
        }

        return {
            email: waitingChange.emailAddress,
            codeAskedForAt: waitingChange.codeAskedForAt,
            codeState: waitingChange.codeState,
            codeExpiresAt: waitingChange.codeExpiresAt,
            expiresAt: waitingChange.codeAskedForAt.plus(Duration.ofMilliseconds(this.settings.emailChangePendingExpiryMs)),
        };
    }

    /**
     * Makes the user's waiting change when `code` is the code that was
     * mailed to its address, and answers the change with the user as
     * they now are. What was typed is read in any letter case, with or
     * without its hyphen or spaces.
     *
     * A code that does not pass throws
     * `InvalidVerificationCodeException`, which says whether another
     * try is allowed or a new code is needed. An address another
     * account took since the change was asked for throws
     * `EmailTakenException`, and nothing is changed.
     */
    public async confirm(
        userId: SessionUserId,
        code: unknown,
        endsOtherSessions: boolean
    ): Promise<{ readonly change: StoredEmailChange; readonly user: AuthUser }>
    {
        const call = "context.auth.confirmEmailChange()";
        const usersTable = this.configuredAuth.usersTable(call);
        const typedCode = VerificationCodeFormat.readTyped(code);
        const codeStore = this.codeStore;
        const settings = this.settings;

        // The outcome is returned, never thrown, from inside the
        // transaction: a throw would roll back the count of a wrong try.
        const attempt = await EmailAddressChange.answeringATakenAddress(async () => await usersTable.lockRow(
            userId,
            async (lockedUser): Promise<ConfirmationAttempt> =>
            {
                if (lockedUser === null)
                {
                    return { outcome: "user-gone" };
                }

                // Text that cannot be a code is no guess at one, so it
                // is answered as a wrong code and uses up no try.
                if (typedCode === null)
                {
                    return { outcome: "wrong-code" };
                }

                const codeCheck = await codeStore.checkTypedCodeForNewAddress(
                    lockedUser,
                    typedCode,
                    settings.verificationMaxAttempts,
                    settings.emailChangePendingExpiryMs
                );

                switch (codeCheck.outcome)
                {
                    case "mismatched":
                        return { outcome: "wrong-code" };
                    case "exhausted":
                    case "no-usable-code":
                        return { outcome: "new-code-needed" };
                    case "matched":
                        if (await usersTable.isEmailHeldByAnotherUser(lockedUser.id, codeCheck.emailAddress))
                        {
                            return { outcome: "email-taken" };
                        }

                        return {
                            outcome: "changed",
                            change: await this.switchAccountToAddress(usersTable, lockedUser, codeCheck.emailAddress, {
                                marksEmailVerified: true,
                                endsSessions: endsOtherSessions,
                            }),
                        };
                }
            }
        ));

        switch (attempt.outcome)
        {
            case "user-gone":
                throw new UserNotFoundError(await usersTable.findByIdStatementText());
            case "wrong-code":
                throw new InvalidVerificationCodeException(false);
            case "new-code-needed":
                throw new InvalidVerificationCodeException(true);
            case "email-taken":
                throw new EmailTakenException();
            case "changed":
                return { change: attempt.change, user: await this.readChangedUser(usersTable, attempt.change.userId) };
        }
    }

    /**
     * Replaces a user's address at once, for the app's own code, and
     * answers the change with the user as they now are. The new
     * address is marked verified only when `marksEmailVerified` is set,
     * and the user's sessions-invalidated stamp is replaced when
     * `endsSessions` is.
     *
     * A user who does not exist throws `UserNotFoundError`, the user's
     * own address throws `EmailUnchangedException`, and an address
     * another account has throws `EmailTakenException`.
     */
    public async replace(
        userId: unknown,
        newEmailAddress: string,
        replacement: { readonly marksEmailVerified: boolean; readonly endsSessions: boolean }
    ): Promise<{ readonly change: StoredEmailChange; readonly user: AuthUser }>
    {
        const usersTable = this.configuredAuth.usersTable("Auth.changeEmail()");

        const outcome = await EmailAddressChange.answeringATakenAddress(async () => await usersTable.lockRow(
            userId,
            async (lockedUser): Promise<Replacement> =>
            {
                if (lockedUser === null)
                {
                    return { outcome: "user-gone" };
                }

                if (EmailAddressChange.isSameAddress(lockedUser.emailAddress, newEmailAddress))
                {
                    return { outcome: "unchanged" };
                }

                if (await usersTable.isEmailHeldByAnotherUser(lockedUser.id, newEmailAddress))
                {
                    return { outcome: "email-taken" };
                }

                return { outcome: "changed", change: await this.switchAccountToAddress(usersTable, lockedUser, newEmailAddress, replacement) };
            }
        ));

        switch (outcome.outcome)
        {
            case "user-gone":
                throw new UserNotFoundError(await usersTable.findByIdStatementText());
            case "unchanged":
                throw new EmailUnchangedException();
            case "email-taken":
                throw new EmailTakenException();
            case "changed":
                return { change: outcome.change, user: await this.readChangedUser(usersTable, outcome.change.userId) };
        }
    }

    /**
     * Hands the notice of a change that stands to the mailer or the
     * queue, to be sent to the address the account had. It never
     * throws: the address is changed whatever becomes of the notice, so
     * a notice that could not be queued is logged, with the user's id
     * and neither address.
     */
    public async sendNoticeOf(change: StoredEmailChange): Promise<void>
    {
        try
        {
            await this.mailOutbox.handOver({
                kind: AuthMailKind.EmailChangeNotice,
                userId: change.userId,
                previousEmail: change.previousEmail,
                newEmail: change.newEmail,
                changedAtMs: Clock.now().toEpochMilliseconds(),
            });
        }
        catch (handOverFailure)
        {
            log().channel("Auth").error(
                "A user's email address was changed, and the notice of it could not be handed over to be sent to the " +
                "address the account had before. The address is changed all the same. The owner of the old address " +
                "has not been told, so tell them another way if the change may not have been theirs.",
                {
                    userId: change.userId,
                    error: ThrownValueDescriber.messageOf(handOverFailure),
                    stack: ThrownValueDescriber.stackOf(handOverFailure),
                }
            );
        }
    }

    /**
     * Moves a locked user's account to the new address, inside the
     * transaction that holds the lock: writes the address on their row,
     * verified or not as `options` says, with a new sessions-invalidated
     * stamp when it ends their sessions, then deletes every link and
     * code the user had, their waiting change of address among them,
     * since each was made for the address they had. Answers what was
     * changed, for the event and the notice that follow.
     */
    private async switchAccountToAddress(
        usersTable: UsersTable,
        lockedUser: LockedUserRow,
        newEmailAddress: string,
        options: { readonly marksEmailVerified: boolean; readonly endsSessions: boolean }
    ): Promise<StoredEmailChange>
    {
        const sessionsInvalidatedStamp = await usersTable.updateEmailAddress(lockedUser, newEmailAddress, {
            marksEmailVerified: options.marksEmailVerified,
            replacesSessionsInvalidatedStamp: options.endsSessions,
        });

        await this.linkStore.deleteEveryLinkOf(lockedUser.id);
        await this.codeStore.deleteEveryCodeOf(lockedUser.id);

        return {
            userId: lockedUser.id,
            previousEmail: lockedUser.emailAddress,
            previousEmailWasVerified: lockedUser.emailVerifiedAt !== null,
            newEmail: newEmailAddress,
            sessionsInvalidatedStamp: sessionsInvalidatedStamp,
            endedSessions: options.endsSessions,
        };
    }

    /**
     * Hands the code's email over once the change waits for its code,
     * and answers what came of it for the call that asked.
     */
    private async handCodeEmailOver(userId: SessionUserId, usersTable: UsersTable): Promise<EmailChangeRequestReport>
    {
        const handOver: AuthMailHandOverReport = await this.mailOutbox.handOver({
            kind: AuthMailKind.EmailChangeCode,
            userId: userId,
        });

        switch (handOver.outcome)
        {
            case AuthMailHandOverOutcome.SendFailed:
                return { outcome: EmailChangeRequestOutcome.SendFailed, error: handOver.error };
            case AuthMailHandOverOutcome.UserGone:
                throw new UserNotFoundError(await usersTable.findByIdStatementText());
            default:
                return { outcome: EmailChangeRequestOutcome.Requested };
        }
    }

    /** The user as their row now is, read once the change's transaction has ended. */
    private async readChangedUser(usersTable: UsersTable, userId: SessionUserId): Promise<AuthUser>
    {
        const storedRow = await usersTable.findById(userId);

        if (storedRow === null)
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        return UserSnapshot.of(storedRow);
    }

    /**
     * Runs a write of a new address, and answers `email-taken` when
     * the database refused it because another row holds the address:
     * two changes to one address made at the same time, where the read
     * that looks for the address found none in either. The transaction
     * is rolled back by then, so nothing was changed.
     */
    private static async answeringATakenAddress<Outcome>(
        writeAddress: () => Promise<Outcome>
    ): Promise<Outcome | { readonly outcome: "email-taken" }>
    {
        try
        {
            return await writeAddress();
        }
        catch (writeFailure)
        {
            if (writeFailure instanceof UniqueViolationError)
            {
                return { outcome: "email-taken" };
            }

            throw writeFailure;
        }
    }

    /**
     * Whether two addresses are one address, as the `email` column
     * compares them: without regard to letter case. Both are ASCII.
     */
    private static isSameAddress(storedAddress: unknown, newEmailAddress: string): boolean
    {
        return typeof storedAddress === "string" && storedAddress.toLowerCase() === newEmailAddress.toLowerCase();
    }
}
