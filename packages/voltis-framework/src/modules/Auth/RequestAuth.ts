import { EmailChangeReason } from "#voltis/modules/Auth/Enums/EmailChangeReason";
import { ImpersonationEndReason } from "#voltis/modules/Auth/Enums/ImpersonationEndReason";
import { ImpersonationRefusal } from "#voltis/modules/Auth/Enums/ImpersonationRefusal";
import { PasswordChangeReason } from "#voltis/modules/Auth/Enums/PasswordChangeReason";
import { SignInFailureReason } from "#voltis/modules/Auth/Enums/SignInFailureReason";
import { SignInMethod } from "#voltis/modules/Auth/Enums/SignInMethod";
import { SignOutReason } from "#voltis/modules/Auth/Enums/SignOutReason";
import { ImpersonationRuleMissingError } from "#voltis/modules/Auth/Errors/ImpersonationRuleMissingError";
import { InvalidAuthOptionError } from "#voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { NotImpersonatingError } from "#voltis/modules/Auth/Errors/NotImpersonatingError";
import { UserNotFoundError } from "#voltis/modules/Auth/Errors/UserNotFoundError";
import { EmailChangedEvent } from "#voltis/modules/Auth/Events/EmailChangedEvent";
import { PasswordChangedEvent } from "#voltis/modules/Auth/Events/PasswordChangedEvent";
import { SignInFailedEvent } from "#voltis/modules/Auth/Events/SignInFailedEvent";
import { ImpersonationActiveException } from "#voltis/modules/Auth/Exceptions/ImpersonationActiveException";
import { ImpersonationRefusedException } from "#voltis/modules/Auth/Exceptions/ImpersonationRefusedException";
import { InvalidCredentialsException } from "#voltis/modules/Auth/Exceptions/InvalidCredentialsException";
import { InvalidMagicLinkException } from "#voltis/modules/Auth/Exceptions/InvalidMagicLinkException";
import { AuthCallInput } from "#voltis/modules/Auth/Internal/AuthCallInput";
import { AuthValueDomain } from "#voltis/modules/Auth/Internal/AuthValueDomain";
import { EstablishedSessionStamp } from "#voltis/modules/Auth/Internal/EstablishedSessionStamp";
import { ImpersonationState } from "#voltis/modules/Auth/Internal/ImpersonationState";
import { LocalPathRule } from "#voltis/modules/Auth/Internal/LocalPathRule";
import { UserSnapshot } from "#voltis/modules/Auth/Internal/UserSnapshot";
import type { ActiveImpersonation } from "#voltis/modules/Auth/Types/ActiveImpersonation";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { ChangePasswordInput } from "#voltis/modules/Auth/Types/ChangePasswordInput";
import type { ChangePasswordOptions } from "#voltis/modules/Auth/Types/ChangePasswordOptions";
import type { ConfirmEmailChangeOptions } from "#voltis/modules/Auth/Types/ConfirmEmailChangeOptions";
import type { EmailChangeRequestReport } from "#voltis/modules/Auth/Types/EmailChangeRequestReport";
import type { EmailChangeResendReport } from "#voltis/modules/Auth/Types/EmailChangeResendReport";
import type { IdentifiedUser } from "#voltis/modules/Auth/Types/IdentifiedUser";
import type { ImpersonateOptions } from "#voltis/modules/Auth/Types/ImpersonateOptions";
import type { ImpersonatedUser } from "#voltis/modules/Auth/Types/ImpersonatedUser";
import type { ImpersonationChange } from "#voltis/modules/Auth/Types/ImpersonationChange";
import type { LoadedSignIn } from "#voltis/modules/Auth/Types/LoadedSignIn";
import type { PendingEmailChange } from "#voltis/modules/Auth/Types/PendingEmailChange";
import type { RequestAuthServices } from "#voltis/modules/Auth/Types/RequestAuthServices";
import type { RequestEmailChangeInput } from "#voltis/modules/Auth/Types/RequestEmailChangeInput";
import type { SessionStanding } from "#voltis/modules/Auth/Types/SessionStanding";
import type { SignInCredentials } from "#voltis/modules/Auth/Types/SignInCredentials";
import { Clock } from "#voltis/modules/DateTime/Clock";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { Context } from "#voltis/modules/Http/Context";
import { UnauthorisedException } from "#voltis/modules/Http/Exceptions/UnauthorisedException";
import type { RequestLogUserIds } from "#voltis/modules/Logging/Contracts/RequestLogUserIdsReader";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { RequestLogFrame } from "#voltis/modules/Logging/Internal/RequestLogFrame";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import { Result } from "#voltis/modules/Utilities/Result/Result";

/**
 * One request's sign-in, handed out by `context.auth`: who is signed
 * in on this request, and the calls that sign a user in and out.
 *
 * - **It belongs to one request.** It is made for the request's own
 *   context by the middleware that loads the signed-in user, and holds
 *   that request's user and nothing else. No singleton holds a user.
 * - **Signing in is `authenticate()`, called once, by a sign-in
 *   route,** or `authenticateWithMagicLink()`, by the route a magic
 *   link's page posts to. The check a protected route makes is the
 *   middleware's, on every request, with nothing to call.
 * - **Every change of the session's user gives it a new id and a new
 *   CSRF token,** and signing in over another user's session starts
 *   from an empty one.
 * - **Signing in as another user never changes whose session it is.**
 *   `impersonate()` records, in the impersonator's own session, who
 *   they act as. `user` is the other user only while that record
 *   holds, and `impersonator` is the session's own user. While it
 *   lasts, the only changes to the session that are allowed are
 *   stopping and signing out.
 * - **A call that changes the session is refused inside a database
 *   transaction,** with `AuthInTransactionError`: the session is saved
 *   as the response is sent, whether or not the transaction commits.
 *   Called after the request's session has closed, as in a streamed
 *   response's producer, it throws the session's own error. The reads
 *   answer there as anywhere.
 * - **Every record logged for the request names who it acts as.** The
 *   logger asks this object for the ids as each record is logged,
 *   through a reader attached to its request frame, so a record always
 *   names the request's user as they are at that moment.
 * - **A change of email address waits until the new address is
 *   proven.** `requestEmailChange()` checks the current password and
 *   has a code sent to the new address, `confirmEmailChange()` makes
 *   the change when that code is typed in, and until then
 *   `pendingEmailChange()` reads the change that waits,
 *   `resendEmailChangeCode()` has a new code sent, and
 *   `cancelEmailChange()` drops it.
 */
export class RequestAuth
{
    public static readonly displayName: string = "RequestAuth";

    /**
     * The query parameter, or form field, a guest's redirect carries the
     * page they asked for in.
     */
    public static readonly INTENDED_PATH_PARAMETER: string = "next";

    /** The session's own user: the impersonator, while signed in as another user. */
    private sessionUser: IdentifiedUser | null;

    /** The impersonation in force, with the user the request acts as because of it. */
    private impersonation: ImpersonatedUser | null;

    /** What the session recorded as an impersonation when the request began. */
    private readonly impersonationAtStart: ActiveImpersonation | null;

    /** Why the impersonation the session recorded ended, once it has. */
    private impersonationEndReason: ImpersonationEndReason | null;

    /** The reason `impersonate()` was given by this request, for the event. It is never stored. */
    private impersonationStartReason: string | null = null;

    /** The sessions-invalidated stamp the session is established under. */
    private establishedStamp: string | null;

    /** How the user was signed in by this request, or `null` when this request signed nobody in. */
    private methodOfSignIn: SignInMethod | null = null;

    /**
     * Why the user the session began with was taken off it, or `null`
     * while they have not been. The first reason stands: a session the
     * loader ended stays ended for that reason, whatever the request
     * does after.
     */
    private reasonForSignOut: SignOutReason | null;

    public constructor(
        private readonly context: Context,
        private readonly services: RequestAuthServices,
        loaded: LoadedSignIn
    )
    {
        this.sessionUser = loaded.sessionUser;
        this.impersonation = loaded.impersonation;
        this.impersonationAtStart = loaded.impersonationAtStart;
        this.impersonationEndReason = loaded.impersonationEndedBy;
        this.establishedStamp = loaded.establishedStamp;
        this.reasonForSignOut = loaded.signOutReason;
        this.attachUserIdsReaderForLogRecords();
    }

    /**
     * The user the request acts as, or `null` for a guest: the signed-in
     * user, or, while they are signed in as another user, that other
     * user. The same value as `context.user`.
     */
    public get user(): AuthUser | null
    {
        const actingUser = this.actingUser();

        return actingUser === null ? null : actingUser.user;
    }

    /** The id of the user the request acts as, or `null` for a guest. */
    public get id(): SessionUserId | null
    {
        const actingUser = this.actingUser();

        return actingUser === null ? null : actingUser.id;
    }

    /**
     * Whether the session has a signed-in user of its own. It is `true`
     * while that user is signed in as another user too, since the
     * session is still theirs.
     */
    public get isAuthenticated(): boolean
    {
        return this.sessionUser !== null;
    }

    /** Whether the signed-in user is signed in as another user on this request. */
    public get isImpersonating(): boolean
    {
        return this.impersonation !== null;
    }

    /**
     * The user who is signed in as another user, for a banner or an
     * audit record, or `null` when nobody is. It is the session's own
     * user, and `user` is who they act as.
     */
    public get impersonator(): AuthUser | null
    {
        return this.impersonation === null || this.sessionUser === null ? null : this.sessionUser.user;
    }

    /**
     * When being signed in as another user ends by itself, at the time
     * limit it was started with, or `null` when nobody is signed in as
     * another user. A page that counts down to it is sent the time
     * left, worked out on the server, never this time itself: a
     * browser's own clock may be wrong.
     */
    public get impersonationEndsAt(): Instant | null
    {
        return this.impersonation === null ? null : this.impersonation.details.endsAt;
    }

    /**
     * How this request signed its user in, for `UserSignedInEvent`, or
     * `null` when it signed nobody in through this object.
     */
    public get signInMethod(): SignInMethod | null
    {
        return this.methodOfSignIn;
    }

    /**
     * Why this request took the user its session began with off it, for
     * `UserSignedOutEvent`, or `null` when it did not through this
     * object or the loader.
     */
    public get signOutReason(): SignOutReason | null
    {
        return this.reasonForSignOut;
    }

    /** The user the request acts as, never `null`: a guest is answered with a `401`. */
    public userOrFail(): AuthUser
    {
        const actingUser = this.actingUser();

        if (actingUser === null)
        {
            throw new UnauthorisedException();
        }

        return actingUser.user;
    }

    /**
     * Signs a user in with their address and password, and answers the
     * user. It checks the password, replaces a hash made with outdated
     * settings, and establishes the session.
     *
     * A sign-in that fails throws `InvalidCredentialsException`, with
     * one message whatever the reason, which is answered as a failed
     * check of the `email` field. While signed in as another user it
     * throws `ImpersonationActiveException`.
     */
    public async authenticate(credentials: SignInCredentials): Promise<AuthUser>
    {
        return (await this.tryAuthenticate(credentials)).unwrap();
    }

    /**
     * `authenticate()`, answering a `Result` in place of throwing for a
     * sign-in that fails, for a caller that goes on to do something of
     * its own with the failure. Every other failure still throws.
     */
    public async tryAuthenticate(credentials: SignInCredentials): Promise<Result<AuthUser, InvalidCredentialsException>>
    {
        await this.services.transactionGate.requireOutsideTransaction("context.auth.authenticate()");
        this.refuseWhileImpersonating();

        const check = await this.services.passwordSignIn.check(
            AuthCallInput.ownValueOf(credentials, "email"),
            AuthCallInput.ownValueOf(credentials, "password")
        );

        if (check.outcome === "failed")
        {
            return await this.reportFailedSignIn(check.emailAddress, check.userId, check.reason);
        }

        const user = await this.attachUserToSession(check.userId, check.sessionsInvalidatedStamp, SignInMethod.Password);

        // The user was deleted between the check of their password and
        // the read of their row, so there is nobody to sign in.
        if (user === null)
        {
            return await this.reportFailedSignIn(null, null, SignInFailureReason.UnknownAddress);
        }

        return Result.ok(user);
    }

    /**
     * Signs in a user the app already holds, such as one who has just
     * signed up, and answers the user as the request now sees them. The
     * user is read again first: one who is gone throws
     * `UserNotFoundError`. A guest's session keeps its values. While
     * signed in as another user it throws
     * `ImpersonationActiveException`.
     */
    public async establishSession(user: AuthUser): Promise<AuthUser>
    {
        await this.services.transactionGate.requireOutsideTransaction("context.auth.establishSession()");
        this.refuseWhileImpersonating();

        const usersTable = this.services.configuredAuth.usersTable("context.auth.establishSession()");
        const userId: unknown = AuthCallInput.ownValueOf(user, "id");
        const establishedUser = usersTable.isReadableId(userId)
            ? await this.attachUserToSession(userId, null, SignInMethod.Direct)
            : null;

        if (establishedUser === null)
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        return establishedUser;
    }

    /**
     * Signs a user in with the token a magic link carried, and answers
     * the user. The link is used up, and nothing else about the account
     * changes: no password is changed, no other session is signed out,
     * and the address is not verified by it.
     *
     * A token that signs nobody in throws `InvalidMagicLinkException`,
     * with one message whatever the reason, which is answered as a
     * failed check of the `token` field. While signed in as another
     * user it throws `ImpersonationActiveException`, and the link is
     * left unused.
     */
    public async authenticateWithMagicLink(token: string): Promise<AuthUser>
    {
        await this.services.transactionGate.requireOutsideTransaction("context.auth.authenticateWithMagicLink()");
        this.refuseWhileImpersonating();

        const linkUse = await this.services.magicLinkManager.useLink(token);

        if (linkUse.outcome === "refused")
        {
            return await this.reportFailedMagicLink(linkUse.userId, linkUse.reason);
        }

        const user = await this.attachUserToSession(linkUse.userId, linkUse.sessionsInvalidatedStamp, SignInMethod.MagicLink);

        // The user was deleted between the use of their link and the
        // read of their row, so there is nobody to sign in.
        if (user === null)
        {
            return await this.reportFailedMagicLink(linkUse.userId, SignInFailureReason.MagicLinkUnusable);
        }

        return user;
    }

    /**
     * Changes the signed-in user's password, after checking their
     * current one. Their other sessions are signed out, unless
     * `{ invalidateOtherSessions: false }` is given, and this session
     * goes on, with a new id. Their outstanding reset links and magic
     * links are deleted either way.
     *
     * The request holds its session's lock from before the password is
     * written until the session is saved. Another request of the same
     * session that runs meanwhile reads the user as changed and the
     * session as not yet saved, and would end the session as out of
     * date; the lock is what makes it leave the session alone. A wait
     * for the lock that outlasts `session.lock.wait` is answered with a
     * `503`.
     *
     * A guest is answered with a `401`. A current password that is not
     * the user's throws `IncorrectPasswordException`, which is answered
     * as a failed check of the `currentPassword` field. While signed in
     * as another user it throws `ImpersonationActiveException`: neither
     * user's password is changed that way.
     */
    public async changePassword(input: ChangePasswordInput, options?: ChangePasswordOptions): Promise<void>
    {
        const call = "context.auth.changePassword()";

        await this.services.transactionGate.requireOutsideTransaction(call);

        const userId = this.sessionUserIdOrFail();

        this.refuseWhileImpersonating();

        const endsOtherSessions = AuthCallInput.readBooleanOption(call, options, "invalidateOtherSessions", true);

        // A lock is given only on the ID this request loaded the session
        // by, and a change of the session's user always changes that ID,
        // so the session it now holds the lock of is still this user's.
        await this.services.sessionControl.takeLock(this.context);

        const sessionsInvalidatedStamp = await this.services.passwordManager.changePasswordOf(userId, input, endsOtherSessions);

        // This session goes on under the user's stamp as the change
        // left it, so it is the one session the change does not end.
        const session = this.context.session;

        EstablishedSessionStamp.write(session, sessionsInvalidatedStamp);
        this.establishedStamp = sessionsInvalidatedStamp;
        session.regenerate();

        await this.services.sessionRevoker.revokeThenDispatch({
            userId: userId,
            revocation: endsOtherSessions
                ? {
                    kind: "revoke",
                    revokeSessions: async () => await session.revokeOthers(),
                    failureMessage: "A user's password was changed, and their other sessions could not be revoked. Each " +
                        "stops working at its next request, when its sessions-invalidated stamp is found not to be the " +
                        "user's, and an open stream of theirs is ended at the next recheck of open streams. With " +
                        "auth.streams.recheckInterval set to null there is no recheck, and such a stream stays open " +
                        "until its client disconnects.",
                }
                : { kind: "none" },
            events: [new PasswordChangedEvent(userId, PasswordChangeReason.Change, endsOtherSessions)],
        });
    }

    /**
     * Asks to change the signed-in user's email address, after checking
     * their current password. A code goes to the new address, and until
     * they type it in with `confirmEmailChange()`, nothing about the
     * account changes: the change waits, in place of one that was
     * waiting before.
     *
     * It answers what it did, as `outcome`: `requested`, `too-soon`
     * when a code for a change of address was sent to the user less
     * than `auth.verification.resendAfter` ago, to any address, or
     * `send-failed` when the email was sent inside this call and the
     * mailer could not send it, with the `error` that says why. A
     * change whose email could not be sent, here or by a queue worker,
     * is kept with its code read as `send-failed`, so a page can say
     * so. A change that was saved dispatches `EmailChangeRequestedEvent`.
     *
     * A guest is answered with a `401`. The address the account already
     * has throws `EmailUnchangedException`, a current password that is
     * not the user's throws `IncorrectPasswordException`, as an account
     * with no password does, and an address another account has throws
     * `EmailTakenException`: each is answered as a failed check of its
     * field. While signed in as another user it throws
     * `ImpersonationActiveException`.
     */
    public async requestEmailChange(input: RequestEmailChangeInput): Promise<EmailChangeRequestReport>
    {
        const call = "context.auth.requestEmailChange()";

        await this.services.transactionGate.requireOutsideTransaction(call);

        const userId = this.sessionUserIdOrFail();

        this.refuseWhileImpersonating();
        await this.services.emailAddressChange.requireBothEmailsSendable(call);

        return await this.services.emailAddressChange.request(userId, input);
    }

    /**
     * Makes the change of address the signed-in user asked for, when
     * `code` is the code that was mailed to the new address, and
     * answers the user as they now are, who is `context.user` from
     * here on. The new address is verified by it. The user's other
     * sessions are signed out, unless
     * `{ invalidateOtherSessions: false }` is given, and this session
     * goes on, with a new id. Their outstanding links and codes are
     * deleted, and a notice is sent to the address the account had,
     * when that address had been verified.
     *
     * The request holds its session's lock from before the address is
     * written until the session is saved, as `changePassword()` does
     * and for the same reason. A wait for the lock that outlasts
     * `session.lock.wait` is answered with a `503`.
     *
     * A guest is answered with a `401`. A code that does not pass
     * throws `InvalidVerificationCodeException`, which says whether
     * another try is allowed or a new code is needed, and an address
     * another account took meanwhile throws `EmailTakenException`,
     * with nothing changed. While signed in as another user it throws
     * `ImpersonationActiveException`.
     */
    public async confirmEmailChange(code: string, options?: ConfirmEmailChangeOptions): Promise<AuthUser>
    {
        const call = "context.auth.confirmEmailChange()";

        await this.services.transactionGate.requireOutsideTransaction(call);

        const userId = this.sessionUserIdOrFail();

        this.refuseWhileImpersonating();

        const endsOtherSessions = AuthCallInput.readBooleanOption(call, options, "invalidateOtherSessions", true);

        // A lock is given only on the ID this request loaded the session
        // by, and a change of the session's user always changes that ID,
        // so the session it now holds the lock of is still this user's.
        await this.services.sessionControl.takeLock(this.context);

        const { change, user } = await this.services.emailAddressChange.confirm(userId, code, endsOtherSessions);

        // This session goes on under the user's stamp as the change
        // left it, so it is the one session the change does not end.
        const session = this.context.session;

        EstablishedSessionStamp.write(session, change.sessionsInvalidatedStamp);
        this.establishedStamp = change.sessionsInvalidatedStamp;
        this.sessionUser = { id: change.userId, user: user };
        session.regenerate();

        try
        {
            await this.services.sessionRevoker.revokeThenDispatch({
                userId: change.userId,
                revocation: endsOtherSessions
                    ? {
                        kind: "revoke",
                        revokeSessions: async () => await session.revokeOthers(),
                        failureMessage: "A user's email address was changed, and their other sessions could not be " +
                            "revoked. Each stops working at its next request, when its sessions-invalidated stamp is " +
                            "found not to be the user's, and an open stream of theirs is ended at the next recheck of " +
                            "open streams. With auth.streams.recheckInterval set to null there is no recheck, and such " +
                            "a stream stays open until its client disconnects.",
                    }
                    : { kind: "none" },
                events: [
                    new EmailChangedEvent(
                        change.userId,
                        change.previousEmail,
                        change.newEmail,
                        EmailChangeReason.Confirmed,
                        change.previousEmailWasVerified
                    ),
                ],
            });
        }
        finally
        {
            if (change.previousEmailWasVerified)
            {
                await this.services.emailAddressChange.sendNoticeOf(change);
            }
        }

        return user;
    }

    /**
     * The change of email address that waits for the user the request
     * acts as to confirm it, or `null` when none does: the new address,
     * how its code stands, and when the change is dropped. For an
     * account page, which shows it with a place to type the code, a
     * way to have a new one sent and a way to cancel, and says so when
     * its code could not be sent.
     *
     * A guest is answered with a `401`. It changes nothing, so it
     * answers while signed in as another user too, with that user's
     * waiting change.
     */
    public async pendingEmailChange(): Promise<PendingEmailChange | null>
    {
        const actingUser = this.actingUser();

        if (actingUser === null)
        {
            throw new UnauthorisedException();
        }

        return await this.services.emailAddressChange.findPendingChange(actingUser.id);
    }

    /**
     * Has a new code sent to the address the signed-in user's waiting
     * change is to, in place of the code it had. It asks for no
     * password: the password was checked when the change was asked
     * for, and the new code goes only to the address chosen then.
     *
     * It answers what it did, as `outcome`: `requested`,
     * `nothing-pending` when no change waits, `too-soon` when a code
     * for a change of address was sent less than
     * `auth.verification.resendAfter` ago, or `send-failed`, with its
     * `error`, when the email was sent inside this call and could not
     * be. A change whose last send failed can have its code sent again
     * at once.
     *
     * A guest is answered with a `401`, and an address another account
     * has taken since throws `EmailTakenException`. While signed in as
     * another user it throws `ImpersonationActiveException`.
     */
    public async resendEmailChangeCode(): Promise<EmailChangeResendReport>
    {
        const call = "context.auth.resendEmailChangeCode()";

        await this.services.transactionGate.requireOutsideTransaction(call);

        const userId = this.sessionUserIdOrFail();

        this.refuseWhileImpersonating();
        await this.services.emailAddressChange.requireBothEmailsSendable(call);

        return await this.services.emailAddressChange.resendCode(userId);
    }

    /**
     * Cancels the signed-in user's waiting change of address, and does
     * nothing when none waits. Its code no longer confirms anything. A
     * new change asked for within `auth.verification.resendAfter` of
     * the cancelled one's code is still answered `too-soon`.
     *
     * A guest is answered with a `401`. While signed in as another
     * user it throws `ImpersonationActiveException`.
     */
    public async cancelEmailChange(): Promise<void>
    {
        await this.services.transactionGate.requireOutsideTransaction("context.auth.cancelEmailChange()");

        const userId = this.sessionUserIdOrFail();

        this.refuseWhileImpersonating();

        await this.services.emailAddressChange.cancel(userId);
    }

    /**
     * Signs the user out: the session's values are removed now, and its
     * row is deleted as the response is sent. `context.user` is `null`
     * for the rest of the request. Called while signed in as another
     * user, it signs the impersonator out altogether.
     */
    public async invalidateSession(): Promise<void>
    {
        await this.services.transactionGate.requireOutsideTransaction("context.auth.invalidateSession()");

        this.context.session.invalidate();

        if (this.impersonation !== null)
        {
            this.impersonationEndReason = ImpersonationEndReason.SessionEnded;
        }

        this.reasonForSignOut ??= SignOutReason.SignedOut;

        this.sessionUser = null;
        this.impersonation = null;
        this.establishedStamp = null;
    }

    /**
     * Signs the signed-in user in as `user`, and answers that user as
     * the request now sees them: for the rest of the request, and on
     * every request of this session until it ends, `context.user` is
     * that user and `impersonator` is the one who is signed in.
     *
     * The session stays the impersonator's own. It is given a new id
     * and a new CSRF token, and the values the app stored in it are
     * removed. `readOnly` and `maxDuration` each default to the setting
     * of that name under `auth.impersonation`, and `reason` to none.
     *
     * A guest is answered with a `401`. A user who is signed in as
     * another user already, one naming themself, and one the app's rule
     * does not answer `true` for, are refused with
     * `ImpersonationRefusedException`. With no rule given to
     * `Auth.configure()` it throws `ImpersonationRuleMissingError`, and
     * a user who is gone throws `UserNotFoundError`.
     */
    public async impersonate(user: AuthUser, options?: ImpersonateOptions): Promise<AuthUser>
    {
        const call = "context.auth.impersonate()";

        await this.services.transactionGate.requireOutsideTransaction(call);

        const impersonator = this.sessionUser;

        if (impersonator === null)
        {
            throw new UnauthorisedException();
        }

        if (this.impersonation !== null)
        {
            throw new ImpersonationRefusedException(ImpersonationRefusal.AlreadyImpersonating);
        }

        const givenUserId: unknown = AuthCallInput.ownValueOf(user, "id");

        if (RequestAuth.isSameUserId(givenUserId, impersonator.id))
        {
            throw new ImpersonationRefusedException(ImpersonationRefusal.OwnAccount);
        }

        const isReadOnly = AuthCallInput.readBooleanOption(call, options, "readOnly", this.services.settings.impersonationIsReadOnly);
        const maxDurationMs = this.readMaxDurationOption(call, options);
        const reason = RequestAuth.readReasonOption(call, options);

        // Read again by id: the row the rule is asked about, and the
        // request then acts as, is the one the table holds now.
        const usersTable = this.services.configuredAuth.usersTable(call);
        const storedRow = usersTable.isReadableId(givenUserId) ? await usersTable.findById(givenUserId) : null;

        if (storedRow === null)
        {
            throw new UserNotFoundError(await usersTable.findByIdStatementText());
        }

        const target: IdentifiedUser = { id: storedRow["id"] as SessionUserId, user: UserSnapshot.of(storedRow) };

        // The id as the table holds it. The one the caller gave may be
        // another spelling of the impersonator's own.
        if (RequestAuth.isSameUserId(target.id, impersonator.id))
        {
            throw new ImpersonationRefusedException(ImpersonationRefusal.OwnAccount);
        }

        if (this.services.impersonationRuleCheck.hasRule === false)
        {
            throw new ImpersonationRuleMissingError();
        }

        if (await this.services.impersonationRuleCheck.allows(impersonator, target) === false)
        {
            throw new ImpersonationRefusedException(ImpersonationRefusal.Rule);
        }

        const details = ImpersonationState.buildImpersonation(
            impersonator.id,
            target.id,
            Clock.now().toEpochMilliseconds(),
            maxDurationMs,
            isReadOnly
        );
        
        const session = this.context.session;

        session.flush();
        ImpersonationState.write(session, details);
        await this.services.sessionControl.replaceIdAndCsrfToken(this.context);

        this.impersonation = { details: details, target: target };
        this.impersonationStartReason = reason;

        return target.user;
    }

    /**
     * Stops being signed in as another user: `context.user` is the
     * impersonator again, for the rest of the request and from then on.
     * The session is given a new id and a new CSRF token, and the
     * values the app stored in it while it lasted are removed.
     *
     * Called by a user who is not signed in as another user it throws
     * `NotImpersonatingError`.
     */
    public async stopImpersonating(): Promise<void>
    {
        await this.services.transactionGate.requireOutsideTransaction("context.auth.stopImpersonating()");

        if (this.impersonation === null)
        {
            throw new NotImpersonatingError();
        }

        const session = this.context.session;

        session.flush();
        ImpersonationState.remove(session);
        await this.services.sessionControl.replaceIdAndCsrfToken(this.context);

        this.impersonation = null;
        this.impersonationEndReason = ImpersonationEndReason.Stopped;
    }

    /**
     * The page a guest asked for before they were sent to the sign-in
     * page, to send them on to once they have signed in. It is read
     * from the request's `next` query parameter, else from a `next`
     * field of its body, and answered only when it is a path inside the
     * app. Anything else answers `fallback`: it is never a full URL,
     * and nothing is built from the request's `Host` header.
     */
    public async intendedPath(fallback: string): Promise<string>
    {
        const request = this.context.request;
        const fromQuery: unknown = request.query.get(RequestAuth.INTENDED_PATH_PARAMETER);

        if (LocalPathRule.accepts(fromQuery))
        {
            return fromQuery;
        }

        const fromBody: unknown = request.hasBody ? await request.body.get(RequestAuth.INTENDED_PATH_PARAMETER) : null;

        return LocalPathRule.accepts(fromBody) ? fromBody : fallback;
    }

    /**
     * Framework wiring, read once the request's session has been saved:
     * how the session stands, for an open stream of the request to be
     * held to, or `null` when the request ends as a guest.
     */
    public sessionStanding(): SessionStanding | null
    {
        if (this.sessionUser === null || this.establishedStamp === null)
        {
            return null;
        }

        return {
            sessionUserId: this.sessionUser.id,
            establishedStamp: this.establishedStamp,
            impersonation: this.impersonation === null ? null : this.impersonation.details,
        };
    }

    /**
     * Framework wiring, read once the request's session has been saved:
     * what the request changed about the session's impersonation. One
     * that was in force when the request began and is not now has
     * ended, and one in force now that was not then has started.
     */
    public impersonationChange(): ImpersonationChange
    {
        const atStart = this.impersonationAtStart;
        const now = this.impersonation === null ? null : this.impersonation.details;

        return {
            ended: atStart !== null && now !== atStart
                ? { impersonation: atStart, reason: this.impersonationEndReason ?? ImpersonationEndReason.SessionEnded }
                : null,
            started: now !== null && now !== atStart
                ? { impersonation: now, reason: this.impersonationStartReason }
                : null,
        };
    }

    /** Framework wiring: the impersonation the session recorded when the request began, or `null` for none. */
    public impersonationRecordedAtStart(): ActiveImpersonation | null
    {
        return this.impersonationAtStart;
    }

    /** The user the request acts as: the one signed in as, while impersonating, and the session's own otherwise. */
    private actingUser(): IdentifiedUser | null
    {
        return this.impersonation === null ? this.sessionUser : this.impersonation.target;
    }

    /**
     * Attaches this request's reader of its user ids to the logger's
     * request frame, once, as the request's user is loaded. Each record
     * then reads the ids from this object's own fields, so a sign-in, a
     * sign-out and the start or end of signing in as another user show
     * in the next record with nothing more to call.
     *
     * The HTTP kernel enters a frame around every request, so a call
     * with none is a context built outside the kernel, as a test
     * builds one, or a fault in how the framework runs a request. It is
     * recorded at debug level: the request goes on, and its records
     * carry no user ids.
     */
    private attachUserIdsReaderForLogRecords(): void
    {
        const readerAttachment = RequestLogFrame.attachUserIdsReader(() => this.userIdsForLogRecords());

        if (readerAttachment === "no-frame")
        {
            log().channel("Auth").debug(
                "The request's user ids could not be added to its log records, because the code is not running inside " +
                "the logger's request frame, which the HTTP kernel enters around every request. This request's records " +
                "carry no user ids. A context built outside the kernel, as a test builds one, has no frame.",
                { method: this.context.request.method, path: this.context.request.path }
            );
        }
    }

    /** The ids a log record carries: the user the request acts as, and the session's own user while signed in as another. */
    private userIdsForLogRecords(): RequestLogUserIds
    {
        const actingUser = this.actingUser();

        return {
            userId: actingUser === null ? null : actingUser.id,
            impersonatorId: this.impersonation === null || this.sessionUser === null ? null : this.sessionUser.id,
        };
    }

    /** The id of the session's own user. A guest is answered with a `401`. */
    private sessionUserIdOrFail(): SessionUserId
    {
        if (this.sessionUser === null)
        {
            throw new UnauthorisedException();
        }

        return this.sessionUser.id;
    }

    /**
     * What is never done while signed in as another user: signing in as
     * anyone, and changing a password or an email address.
     */
    private refuseWhileImpersonating(): void
    {
        if (this.impersonation !== null)
        {
            throw new ImpersonationActiveException();
        }
    }

    /**
     * How long an impersonation may last, in milliseconds: the call's
     * `maxDuration`, or the app's setting when the call names none.
     */
    private readMaxDurationOption(call: string, options: unknown): number
    {
        const maxDuration: unknown = AuthCallInput.ownValueOf(options, "maxDuration");

        if (maxDuration === undefined)
        {
            return this.services.settings.impersonationMaxDurationMs;
        }

        const maxDurationMs = AuthValueDomain.fixedMillisecondsOf(maxDuration);

        if (maxDurationMs === null || ImpersonationState.isDuration(maxDurationMs) === false)
        {
            throw new InvalidAuthOptionError(
                call,
                "maxDuration",
                "must be a Duration of a fixed length, longer than nothing, when it is given."
            );
        }

        return maxDurationMs;
    }

    /**
     * The reason `call` was given, with every control character and
     * line separator removed, or `null` when it was given none or
     * nothing is left of it. Text that is not well-formed is refused.
     */
    private static readReasonOption(call: string, options: unknown): string | null
    {
        const reason: unknown = AuthCallInput.ownValueOf(options, "reason");

        if (reason === undefined)
        {
            return null;
        }

        if (typeof reason !== "string" || reason.isWellFormed() === false)
        {
            throw new InvalidAuthOptionError(call, "reason", "must be well-formed text when it is given.");
        }

        const readableReason = reason.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, "").trim();

        return readableReason === "" ? null : readableReason;
    }

    /** Whether two user ids name one user, compared as text: a caller may hold an integer id as a string. */
    private static isSameUserId(first: unknown, second: SessionUserId): boolean
    {
        return (typeof first === "string" || typeof first === "number") && String(first) === String(second);
    }

    /**
     * Makes `userId` the session's user and this request's user, and
     * answers the user, or `null` when no live row has that id.
     *
     * The session keeps the sessions-invalidated stamp it is
     * established under: `stampReadWithCredentials` when a password was
     * just checked, so the stamp is the one that belonged to that
     * password, and the row's own otherwise. A session that held
     * another user is invalidated first, so nothing of theirs is
     * carried over.
     */
    private async attachUserToSession(
        userId: SessionUserId,
        stampReadWithCredentials: string | null,
        method: SignInMethod
    ): Promise<AuthUser | null>
    {
        const storedRow = await this.services.configuredAuth.usersTable("context.auth").findById(userId);

        if (storedRow === null)
        {
            return null;
        }

        // The id as the table holds it. The one the caller gave may be
        // another spelling of it, which finds the row and is not the id
        // the user's other sessions are kept under.
        const storedUserId = storedRow["id"] as SessionUserId;
        const session = this.context.session;
        const sessionUserId = session.userId;

        if (sessionUserId !== null && String(sessionUserId) !== String(storedUserId))
        {
            session.invalidate();
            this.reasonForSignOut ??= SignOutReason.ReplacedBySignIn;
        }

        const establishedStamp = stampReadWithCredentials ?? RequestAuth.stampOf(storedRow);

        session.attachUser(storedUserId);
        EstablishedSessionStamp.write(session, establishedStamp);

        this.sessionUser = { id: storedUserId, user: UserSnapshot.of(storedRow) };
        this.establishedStamp = establishedStamp;
        this.methodOfSignIn = method;

        return this.sessionUser.user;
    }

    /**
     * Tells the app's listeners that a sign-in failed, logs it without
     * the address, and answers the one failure every such sign-in gets.
     */
    private async reportFailedSignIn(
        emailAddress: string | null,
        userId: SessionUserId | null,
        reason: SignInFailureReason
    ): Promise<Result<AuthUser, InvalidCredentialsException>>
    {
        log().channel("Auth").debug(
            "A sign-in with an address and a password failed. The address is left out of this record.",
            { method: this.context.request.method, path: this.context.request.path, reason: reason, userId: userId }
        );

        await this.services.frameworkEvents.dispatch(new SignInFailedEvent(emailAddress, userId, reason));

        return Result.error(new InvalidCredentialsException());
    }

    /**
     * Tells the app's listeners that a sign-in with a magic link
     * failed, logs it, and throws the one failure every such sign-in
     * gets. The event and the log record hold no address and no token.
     */
    private async reportFailedMagicLink(userId: SessionUserId | null, reason: SignInFailureReason): Promise<never>
    {
        log().channel("Auth").debug(
            "A sign-in with a magic link failed. The link's token is left out of this record.",
            { method: this.context.request.method, path: this.context.request.path, reason: reason, userId: userId }
        );

        await this.services.frameworkEvents.dispatch(new SignInFailedEvent(null, userId, reason));

        throw new InvalidMagicLinkException();
    }

    private static stampOf(storedRow: Readonly<Record<string, unknown>>): string
    {
        return storedRow["sessionsInvalidatedStamp"] as string;
    }
}
