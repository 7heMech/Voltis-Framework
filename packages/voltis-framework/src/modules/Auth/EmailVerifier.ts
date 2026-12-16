import type { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { VerificationCodeFormat } from "#voltis/modules/Auth/Codes/VerificationCodeFormat";
import type { VerificationCodeStore } from "#voltis/modules/Auth/Codes/VerificationCodeStore";
import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthMailHandOverOutcome } from "#voltis/modules/Auth/Enums/AuthMailHandOverOutcome";
import { VerificationCodePurpose } from "#voltis/modules/Auth/Enums/VerificationCodePurpose";
import { VerificationSendOutcome } from "#voltis/modules/Auth/Enums/VerificationSendOutcome";
import { UserNotFoundError } from "#voltis/modules/Auth/Errors/UserNotFoundError";
import { EmailVerifiedEvent } from "#voltis/modules/Auth/Events/EmailVerifiedEvent";
import { InvalidVerificationCodeException } from "#voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import { AuthCallInput } from "#voltis/modules/Auth/Internal/AuthCallInput";
import type { AuthMailOutbox } from "#voltis/modules/Auth/Internal/AuthMailOutbox";
import type { AuthTransactionGate } from "#voltis/modules/Auth/Internal/AuthTransactionGate";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { VerificationCodeStatus } from "#voltis/modules/Auth/Types/VerificationCodeStatus";
import type { VerificationSendReport } from "#voltis/modules/Auth/Types/VerificationSendReport";
import type { FrameworkEventDispatcher } from "#voltis/modules/Events/FrameworkEventDispatcher";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/** What checking a typed code for a user came to, once the transaction that checked it has ended. */
type VerificationAttempt =
    | { readonly outcome: "verified"; readonly userId: SessionUserId; readonly changedRow: boolean }
    | { readonly outcome: "user-gone" }
    | { readonly outcome: "wrong-code" }
    | { readonly outcome: "new-code-needed" };

/**
 * Email verification, behind the `EmailVerification` facade and the
 * `emailVerification()` helper, and injectable by its type: it mails a
 * user a code, says how that code stands, and marks their address
 * verified when they type it in.
 *
 * - **A code is typed in by the signed-in user of the account it was
 *   sent for.** The app's controller passes `context.auth.userOrFail()`,
 *   so verifying needs the account's own session and the code from its
 *   mailbox together. Someone who signed up with another person's
 *   address has the session and not the code, and the address's owner
 *   has the code and not the session.
 * - **A code works once,** for `auth.verification.codeExpiry`, and
 *   stops working after `auth.verification.maxAttempts` wrong tries.
 *   Tries made at the same time take turns, under a lock on the user's
 *   row, so they cannot pass the limit together.
 * - **A code is for the address it was mailed to,** and fails once the
 *   account's address has changed.
 * - **`verify()` is refused inside a database transaction,** with
 *   `AuthInTransactionError`: a wrong try must be counted whether or
 *   not that transaction commits.
 *
 * It holds settings and nothing about any request or any user.
 */
export class EmailVerifier
{
    public static readonly displayName: string = "EmailVerifier";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly transactionGate: AuthTransactionGate,
        private readonly codeStore: VerificationCodeStore,
        private readonly mailOutbox: AuthMailOutbox,
        private readonly frameworkEvents: FrameworkEventDispatcher,
        private readonly settings: AuthSettings
    ) {}

    /**
     * Mails the user a verification code, which replaces any earlier
     * one, and answers what it did, as `outcome`: `requested`,
     * `too-soon` when a code was sent less than
     * `auth.verification.resendAfter` ago, `already-verified`, or
     * `send-failed` when the email was sent inside this call and the
     * mailer could not send it, with the `error` that says why. Nothing
     * is sent for the last three. A send a queue worker could not make
     * is answered `requested` here, and shows in `codeStatus()`.
     *
     * A failed send is answered and not thrown because the caller's own
     * work has been done by then: a sign-up that has made its user
     * should not fail over an email the user can ask for again. A
     * caller that should fail throws the answer's `error`. A user who
     * no longer exists throws `UserNotFoundError`, and an email that
     * could not be queued is thrown.
     */
    public async send(user: AuthUser): Promise<VerificationSendReport>
    {
        const call = "EmailVerification.send()";
        const usersTable = this.configuredAuth.usersTable(call);

        await this.mailOutbox.requireSendable(call, AuthMailKind.EmailVerification);

        const userId: unknown = AuthCallInput.ownValueOf(user, "id");
        const storedRow = usersTable.isReadableId(userId) ? await usersTable.findById(userId) : null;

        if (storedRow === null)
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        if (storedRow["emailVerifiedAt"] !== null)
        {
            return { outcome: VerificationSendOutcome.AlreadyVerified };
        }

        const storedUserId = storedRow["id"] as SessionUserId;

        // Read here for the answer. The sender checks the wait for the
        // next code again, under the lock on the user's row, before it
        // makes a code.
        if (await this.codeStore.wasIssuedWithin(
            storedUserId,
            VerificationCodePurpose.VerifyCurrentAddress,
            this.settings.verificationResendAfterMs
        ))
        {
            return { outcome: VerificationSendOutcome.TooSoon };
        }

        const handOver = await this.mailOutbox.handOver({ kind: AuthMailKind.EmailVerification, userId: storedUserId });

        switch (handOver.outcome)
        {
            case AuthMailHandOverOutcome.TooSoon:
                return { outcome: VerificationSendOutcome.TooSoon };
            case AuthMailHandOverOutcome.AlreadyVerified:
                return { outcome: VerificationSendOutcome.AlreadyVerified };
            case AuthMailHandOverOutcome.UserGone:
                throw new UserNotFoundError(await usersTable.findByIdStatementText());
            case AuthMailHandOverOutcome.SendFailed:
                return { outcome: VerificationSendOutcome.SendFailed, error: handOver.error };
            default:
                return { outcome: VerificationSendOutcome.Requested };
        }
    }

    /**
     * How the user's verification code stands, for the page where the
     * code is typed in: `usable`, `no-longer-usable` once it has
     * expired or had its last wrong try, or `send-failed` when its
     * email could not be sent, by the call that asked for it or by a
     * queue worker. With it come the time the code's email was sent or
     * tried, and the time the code stops working.
     *
     * It answers `null` when there is nothing to show: no code was
     * asked for, the address is already verified, or a queue worker
     * has not made the code yet, since a code is made by whatever
     * sends its email.
     *
     * It only reads, so it can be called inside a database
     * transaction. A user who no longer exists throws
     * `UserNotFoundError`.
     */
    public async codeStatus(user: AuthUser): Promise<VerificationCodeStatus | null>
    {
        const usersTable = this.configuredAuth.usersTable("EmailVerification.codeStatus()");
        const userId: unknown = AuthCallInput.ownValueOf(user, "id");
        const storedRow = usersTable.isReadableId(userId) ? await usersTable.findById(userId) : null;

        if (storedRow === null)
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        if (storedRow["emailVerifiedAt"] !== null)
        {
            return null;
        }

        // The address the row holds now: a code mailed to an address
        // the account no longer has is not this address's code.
        return await this.codeStore.findVerificationCodeFor(
            storedRow["id"] as SessionUserId,
            storedRow["email"] as string,
            this.settings.verificationMaxAttempts
        );
    }

    /**
     * Marks the user's address verified when `code` is the code that
     * was mailed to it. What was typed is read in any letter case, with
     * or without its hyphen or spaces. An address that is already
     * verified resolves, and changes nothing.
     *
     * A code that does not pass throws
     * `InvalidVerificationCodeException`, which says whether another
     * try is allowed or a new code is needed. A user who no longer
     * exists throws `UserNotFoundError`.
     */
    public async verify(user: AuthUser, code: string): Promise<void>
    {
        const call = "EmailVerification.verify()";
        const usersTable = this.configuredAuth.usersTable(call);

        await this.transactionGate.requireOutsideTransaction(call);

        const typedCode = VerificationCodeFormat.readTyped(code);
        const codeStore = this.codeStore;
        const maxAttempts = this.settings.verificationMaxAttempts;

        // The outcome is returned, never thrown, from inside the
        // transaction: a throw would roll back the count of a wrong try.
        const attempt = await usersTable.lockRow(
            AuthCallInput.ownValueOf(user, "id"),
            async function(lockedUser): Promise<VerificationAttempt>
            {
                if (lockedUser === null)
                {
                    return { outcome: "user-gone" };
                }

                if (lockedUser.emailVerifiedAt !== null)
                {
                    return { outcome: "verified", userId: lockedUser.id, changedRow: false };
                }

                // Text that cannot be a code is no guess at one, so it
                // is answered as a wrong code and uses up no try.
                if (typedCode === null)
                {
                    return { outcome: "wrong-code" };
                }

                const codeCheck = await codeStore.checkTypedCode(
                    lockedUser,
                    VerificationCodePurpose.VerifyCurrentAddress,
                    typedCode,
                    maxAttempts
                );

                switch (codeCheck.outcome)
                {
                    case "matched":
                        return {
                            outcome: "verified",
                            userId: lockedUser.id,
                            changedRow: await usersTable.markEmailVerified(lockedUser),
                        };
                    case "mismatched":
                        return { outcome: "wrong-code" };
                    case "exhausted":
                    case "no-usable-code":
                        return { outcome: "new-code-needed" };
                }
            }
        );

        switch (attempt.outcome)
        {
            case "user-gone":
                throw new UserNotFoundError(await usersTable.findByIdStatementText());
            case "wrong-code":
                throw new InvalidVerificationCodeException(false);
            case "new-code-needed":
                throw new InvalidVerificationCodeException(true);
            case "verified":
                if (attempt.changedRow)
                {
                    await this.frameworkEvents.dispatch(new EmailVerifiedEvent(attempt.userId));
                }
        }
    }
}
