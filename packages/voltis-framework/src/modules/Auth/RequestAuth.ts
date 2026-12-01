import { PasswordChangeReason } from "@voltis/modules/Auth/Enums/PasswordChangeReason";
import { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { UserNotFoundError } from "@voltis/modules/Auth/Errors/UserNotFoundError";
import { PasswordChangedEvent } from "@voltis/modules/Auth/Events/PasswordChangedEvent";
import { SignInFailedEvent } from "@voltis/modules/Auth/Events/SignInFailedEvent";
import { InvalidCredentialsException } from "@voltis/modules/Auth/Exceptions/InvalidCredentialsException";
import { InvalidMagicLinkException } from "@voltis/modules/Auth/Exceptions/InvalidMagicLinkException";
import { AuthCallInput } from "@voltis/modules/Auth/Internal/AuthCallInput";
import type { AuthTransactionGate } from "@voltis/modules/Auth/Internal/AuthTransactionGate";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { EstablishedSessionCount } from "@voltis/modules/Auth/Internal/EstablishedSessionCount";
import { LocalPathRule } from "@voltis/modules/Auth/Internal/LocalPathRule";
import type { PasswordSignIn } from "@voltis/modules/Auth/Internal/PasswordSignIn";
import type { RequestSessionControl } from "@voltis/modules/Auth/Internal/RequestSessionControl";
import type { UserSessionRevoker } from "@voltis/modules/Auth/Internal/UserSessionRevoker";
import { UserSnapshot } from "@voltis/modules/Auth/Internal/UserSnapshot";
import type { MagicLinkManager } from "@voltis/modules/Auth/MagicLinkManager";
import type { PasswordManager } from "@voltis/modules/Auth/PasswordManager";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { ChangePasswordInput } from "@voltis/modules/Auth/Types/ChangePasswordInput";
import type { ChangePasswordOptions } from "@voltis/modules/Auth/Types/ChangePasswordOptions";
import type { SignInCredentials } from "@voltis/modules/Auth/Types/SignInCredentials";
import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import type { Context } from "@voltis/modules/Http/Context";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
import { Result } from "@voltis/modules/Utilities/Result/Result";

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
 * - **A call that changes the session is refused inside a database
 *   transaction,** with `AuthInTransactionError`: the session is saved
 *   as the response is sent, whether or not the transaction commits.
 *   Called after the request's session has closed, as in a streamed
 *   response's producer, it throws the session's own error. The reads
 *   answer there as anywhere.
 */
export class RequestAuth
{
    public static readonly displayName: string = "RequestAuth";

    /**
     * The query parameter, or form field, a guest's redirect carries the
     * page they asked for in.
     */
    public static readonly INTENDED_PATH_PARAMETER: string = "next";

    private currentUser: AuthUser | null;

    private currentUserId: SessionUserId | null;

    /** How the user was signed in by this request, or `null` when this request signed nobody in. */
    private methodOfSignIn: SignInMethod | null = null;

    public constructor(
        private readonly context: Context,
        private readonly configuredAuth: ConfiguredAuth,
        private readonly transactionGate: AuthTransactionGate,
        private readonly passwordSignIn: PasswordSignIn,
        private readonly passwordManager: PasswordManager,
        private readonly magicLinkManager: MagicLinkManager,
        private readonly sessionRevoker: UserSessionRevoker,
        private readonly sessionControl: RequestSessionControl,
        private readonly frameworkEvents: FrameworkEventDispatcher,
        loadedUser: { readonly id: SessionUserId; readonly user: AuthUser } | null
    )
    {
        this.currentUser = loadedUser === null ? null : loadedUser.user;
        this.currentUserId = loadedUser === null ? null : loadedUser.id;
    }

    /** The signed-in user, or `null` for a guest. The same value as `context.user`. */
    public get user(): AuthUser | null
    {
        return this.currentUser;
    }

    /** The signed-in user's id, or `null` for a guest. */
    public get id(): SessionUserId | null
    {
        return this.currentUserId;
    }

    public get isAuthenticated(): boolean
    {
        return this.currentUser !== null;
    }

    /**
     * How this request signed its user in, for `UserSignedInEvent`, or
     * `null` when it signed nobody in through this object.
     */
    public get signInMethod(): SignInMethod | null
    {
        return this.methodOfSignIn;
    }

    /** The signed-in user, never `null`: a guest is answered with a `401`. */
    public userOrFail(): AuthUser
    {
        if (this.currentUser === null)
        {
            throw new UnauthorisedException();
        }

        return this.currentUser;
    }

    /**
     * Signs a user in with their address and password, and answers the
     * user. It checks the password, replaces a hash made with outdated
     * settings, and establishes the session.
     *
     * A sign-in that fails throws `InvalidCredentialsException`, with
     * one message whatever the reason, which is answered as a failed
     * check of the `email` field.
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
        await this.transactionGate.requireOutsideTransaction("context.auth.authenticate()");

        const check = await this.passwordSignIn.check(
            AuthCallInput.ownValueOf(credentials, "email"),
            AuthCallInput.ownValueOf(credentials, "password")
        );

        if (check.outcome === "failed")
        {
            return await this.reportFailedSignIn(check.emailAddress, check.userId, check.reason);
        }

        const user = await this.attachUserToSession(check.userId, check.sessionsInvalidatedCount, SignInMethod.Password);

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
     * `UserNotFoundError`. A guest's session keeps its values.
     */
    public async establishSession(user: AuthUser): Promise<AuthUser>
    {
        await this.transactionGate.requireOutsideTransaction("context.auth.establishSession()");

        const usersTable = this.configuredAuth.usersTable("context.auth.establishSession()");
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
     * failed check of the `token` field.
     */
    public async authenticateWithMagicLink(token: string): Promise<AuthUser>
    {
        await this.transactionGate.requireOutsideTransaction("context.auth.authenticateWithMagicLink()");

        const linkUse = await this.magicLinkManager.useLink(token);

        if (linkUse.outcome === "refused")
        {
            return await this.reportFailedMagicLink(linkUse.userId, linkUse.reason);
        }

        const user = await this.attachUserToSession(linkUse.userId, linkUse.sessionsInvalidatedCount, SignInMethod.MagicLink);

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
     * as a failed check of the `currentPassword` field.
     */
    public async changePassword(input: ChangePasswordInput, options?: ChangePasswordOptions): Promise<void>
    {
        const call = "context.auth.changePassword()";
        const userId = this.currentUserId;

        if (userId === null)
        {
            throw new UnauthorisedException();
        }

        await this.transactionGate.requireOutsideTransaction(call);

        const endsOtherSessions = AuthCallInput.readBooleanOption(call, options, "invalidateOtherSessions", true);

        // A lock is given only on the ID this request loaded the session
        // by, and a change of the session's user always changes that ID,
        // so the session it now holds the lock of is still this user's.
        await this.sessionControl.takeLock(this.context);

        const sessionsInvalidatedCount = await this.passwordManager.changePasswordOf(userId, input, endsOtherSessions);

        // This session goes on under the user's count as the change
        // left it, so it is the one session the change does not end.
        const session = this.context.session;

        EstablishedSessionCount.write(session, sessionsInvalidatedCount);
        session.regenerate();

        await this.sessionRevoker.revokeThenDispatch({
            userId: userId,
            revocation: endsOtherSessions
                ? {
                    kind: "revoke",
                    revokeSessions: async () => await session.revokeOthers(),
                    failureMessage: "A user's password was changed, and their other sessions could not be revoked. Each " +
                        "stops working at its next request, when its sessions-invalidated count is found to be older than " +
                        "the user's, and an open stream of theirs stays open until its session expires.",
                }
                : { kind: "none" },
            events: [new PasswordChangedEvent(userId, PasswordChangeReason.Change, endsOtherSessions)],
        });
    }

    /**
     * Signs the user out: the session's values are removed now, and its
     * row is deleted as the response is sent. `context.user` is `null`
     * for the rest of the request.
     */
    public async invalidateSession(): Promise<void>
    {
        await this.transactionGate.requireOutsideTransaction("context.auth.invalidateSession()");

        this.context.session.invalidate();
        this.currentUser = null;
        this.currentUserId = null;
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
     * Makes `userId` the session's user and this request's user, and
     * answers the user, or `null` when no live row has that id.
     *
     * The session keeps the sessions-invalidated count it is
     * established under: `countReadWithCredentials` when a password was
     * just checked, so the count is the one that belonged to that
     * password, and the row's own otherwise. A session that held
     * another user is invalidated first, so nothing of theirs is
     * carried over.
     */
    private async attachUserToSession(
        userId: SessionUserId,
        countReadWithCredentials: number | null,
        method: SignInMethod
    ): Promise<AuthUser | null>
    {
        const storedRow = await this.configuredAuth.usersTable("context.auth").findById(userId);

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
        }

        session.attachUser(storedUserId);
        EstablishedSessionCount.write(session, countReadWithCredentials ?? RequestAuth.countOf(storedRow));

        this.currentUser = UserSnapshot.of(storedRow);
        this.currentUserId = storedUserId;
        this.methodOfSignIn = method;

        return this.currentUser;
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

        await this.frameworkEvents.dispatch(new SignInFailedEvent(emailAddress, userId, reason));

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

        await this.frameworkEvents.dispatch(new SignInFailedEvent(null, userId, reason));

        throw new InvalidMagicLinkException();
    }

    private static countOf(storedRow: Readonly<Record<string, unknown>>): number
    {
        return storedRow["sessionsInvalidatedCount"] as number;
    }
}
