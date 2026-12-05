import { ImpersonationEndReason } from "@voltis/modules/Auth/Enums/ImpersonationEndReason";
import type { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { SignOutReason } from "@voltis/modules/Auth/Enums/SignOutReason";
import { AuthNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { AuthNotStartedError } from "@voltis/modules/Auth/Errors/AuthNotStartedError";
import { ImpersonationEndedException } from "@voltis/modules/Auth/Exceptions/ImpersonationEndedException";
import { ImpersonationReadOnlyException } from "@voltis/modules/Auth/Exceptions/ImpersonationReadOnlyException";
import type { AuthMailReadiness } from "@voltis/modules/Auth/Internal/AuthMailReadiness";
import { EstablishedSessionStamp } from "@voltis/modules/Auth/Internal/EstablishedSessionStamp";
import { ImpersonationState } from "@voltis/modules/Auth/Internal/ImpersonationState";
import { UserSnapshot } from "@voltis/modules/Auth/Internal/UserSnapshot";
import type { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import { AllowWritesWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWritesWhileImpersonatingMiddleware";
import { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import { RequestAuth } from "@voltis/modules/Auth/RequestAuth";
import type { ActiveImpersonation } from "@voltis/modules/Auth/Types/ActiveImpersonation";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { IdentifiedUser } from "@voltis/modules/Auth/Types/IdentifiedUser";
import type { LoadedSignIn } from "@voltis/modules/Auth/Types/LoadedSignIn";
import type { RequestAuthServices } from "@voltis/modules/Auth/Types/RequestAuthServices";
import type { StoredUserRow } from "@voltis/modules/Auth/Types/StoredUserRow";
import { Clock } from "@voltis/modules/DateTime/Clock";
import type { RequestAuthBinding } from "@voltis/modules/Http/Auth/Contracts/RequestAuthBinding";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { MiddlewareIdentity } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { ServedRoute } from "@voltis/modules/Http/Routing/Types/ServedRoute";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * Loads the signed-in user of each request, and keeps each request's
 * sign-in state for `context.auth` and `context.user`. It is what the
 * HTTP module reaches the auth system through.
 *
 * - **Each request's state is kept against its own context,** in a
 *   `WeakMap`, and nowhere else. This object is one for the process,
 *   and holds no user itself.
 * - **A guest costs no read.** The users table is read only for a
 *   session that has a user: one read, by primary key, on the write
 *   side, which never selects the password hash.
 * - **A session stops working when its user is gone, or was signed out
 *   everywhere since it was made.** A session whose user has no row, or
 *   whose sessions-invalidated stamp is not the row's, is invalidated,
 *   and the request goes on as a guest.
 * - **A session another request is changing is not deleted.** A change
 *   of password writes the user's row before its request saves the
 *   session, and holds the session's lock between the two. A request
 *   that reads the session in that time is a guest, and leaves the
 *   session's row and cookie as they are: an out-of-date session is
 *   deleted only while it still holds the ID this request loaded it by
 *   and no other request holds its lock.
 * - **A user signed in as another user is checked again on every
 *   request.** The session stays the impersonator's own, and its
 *   record of the impersonation makes the request act as the other
 *   user only while the record can be read, names the session's user as
 *   the impersonator, has not passed its time limit, names a user who
 *   still has a row, and the app's rule still answers `true`. One more
 *   read by primary key, only on such a request. A record that fails is
 *   removed, and the request goes on as the impersonator, so a fault
 *   never leaves a request acting as the other user.
 * - **While signed in as another user in read-only mode, a request
 *   that would change something is refused** before its handler runs,
 *   unless its route carries `AllowWritesWhileImpersonatingMiddleware`.
 *   It is judged by the method the request is handled as. A request
 *   that would change something is refused too when it finds the
 *   impersonation has just ended by itself, since the page that sent
 *   it showed the other user.
 * - **A read that fails is thrown.** Answering as a guest would sign
 *   the visitor out over a fault of the database's.
 * - **The response is marked private to caches,** since what a route in
 *   the web group answers can depend on who asked.
 */
export class AuthLifecycle implements RequestAuthBinding
{
    public static readonly displayName: string = "AuthLifecycle";

    /** What the loader finds for a request with nobody signed in. */
    private static readonly GUEST: LoadedSignIn = {
        sessionUser: null,
        establishedStamp: null,
        impersonation: null,
        impersonationAtStart: null,
        impersonationEndedBy: null,
        signOutReason: null,
    };

    /** The methods a request is handled as that change nothing. Every other method may. */
    private static readonly METHODS_THAT_CHANGE_NOTHING: ReadonlySet<string> = new Set([
        HttpMethod.GET,
        HttpMethod.HEAD,
        HttpMethod.OPTIONS,
    ]);

    private readonly requestAuths: WeakMap<Context, RequestAuth> = new WeakMap();

    public constructor(
        private readonly services: RequestAuthServices,
        private readonly mailReadiness: AuthMailReadiness,
        private readonly areSessionsEnabled: boolean,
        private readonly applicationUrl: string | null,
        private readonly isProductionEnvironment: boolean
    ) {}

    /**
     * Finds out who is signed in on `context`'s request, for
     * `LoadAuthenticatedUserMiddleware`. One already started is left as
     * it is. With sessions turned off there is nobody to find, and the
     * request is a guest.
     *
     * The request's sign-in state is kept before a request that
     * impersonation forbids is refused, so the exception's handlers can
     * still read `context.auth`.
     */
    public async start(context: Context): Promise<void>
    {
        if (this.requestAuths.has(context))
        {
            return;
        }

        context.response.forbidSharedCaching();

        const loadedSignIn = this.areSessionsEnabled ? await this.loadSignInOf(context) : AuthLifecycle.GUEST;

        this.requestAuths.set(context, new RequestAuth(context, this.services, loadedSignIn));
        this.refuseWhatImpersonationForbids(context, loadedSignIn);
    }

    public authFor(context: Context): RequestAuth
    {
        return this.requireStarted(context, "context.auth");
    }

    public userFor(context: Context): AuthUser | null
    {
        return this.requireStarted(context, "context.user").user;
    }

    public hasAuth(context: Context): boolean
    {
        return this.requestAuths.has(context);
    }

    /**
     * The sign-in state of `context`'s request, for a middleware that
     * needs it: `usedBy` names the middleware in the error a route
     * without the loader is given.
     */
    public requireStarted(context: Context, usedBy: string): RequestAuth
    {
        const requestAuth = this.requestAuths.get(context);

        if (requestAuth === undefined)
        {
            throw new AuthNotStartedError(usedBy);
        }

        return requestAuth;
    }

    /** The sign-in state of `context`'s request, or `null` on a route the loader did not run on. */
    public startedAuthOf(context: Context): RequestAuth | null
    {
        return this.requestAuths.get(context) ?? null;
    }

    /**
     * How `context`'s request signed its user in, or `null` when it
     * signed nobody in through `context.auth`, or has no sign-in state.
     */
    public signInMethodOf(context: Context): SignInMethod | null
    {
        const requestAuth = this.requestAuths.get(context);

        return requestAuth === undefined ? null : requestAuth.signInMethod;
    }

    /**
     * Why `context`'s request took the user its session began with off
     * it, or `null` when it did not through `context.auth` or the
     * loader, or has no sign-in state.
     */
    public signOutReasonOf(context: Context): SignOutReason | null
    {
        const requestAuth = this.requestAuths.get(context);

        return requestAuth === undefined ? null : requestAuth.signOutReason;
    }

    /**
     * Stops the server from starting when a route loads the signed-in
     * user and the app never named its users table: every request to
     * such a route would fail. An app that uses no auth takes the
     * loader out of its web group, and nothing is asked of it here.
     *
     * In an app that did name its table, the auth emails it named mail
     * classes for are checked too, whether or not a route loads the
     * user: a mail class the container could not build, or a link that
     * could not be built, stops the server.
     */
    public checkBeforeServing(servedRoutes: readonly ServedRoute[]): void
    {
        // The container only uses this class as a lookup token; the cast
        // bridges the strict variance on the constructor signature.
        const loaderIdentity = LoadAuthenticatedUserMiddleware as unknown as MiddlewareIdentity;
        const loadsSignedInUser = servedRoutes.some((servedRoute) => servedRoute.middleware.includes(loaderIdentity));

        if (this.services.configuredAuth.isConfigured === false)
        {
            if (loadsSignedInUser)
            {
                throw new AuthNotConfiguredError("A route that runs LoadAuthenticatedUserMiddleware");
            }

            return;
        }

        this.mailReadiness.checkBeforeServing();

        if (loadsSignedInUser)
        {
            this.warnOfInsecureApplicationUrl();
        }
    }

    /**
     * What the request's session says of who is signed in: the
     * session's own user, when they can still be signed in, and the
     * impersonation it records, when that still holds.
     */
    private async loadSignInOf(context: Context): Promise<LoadedSignIn>
    {
        const session = context.session;
        const sessionUserId = session.userId;

        if (sessionUserId === null)
        {
            return AuthLifecycle.GUEST;
        }

        const usersTable = this.services.configuredAuth.usersTable("LoadAuthenticatedUserMiddleware");
        const isUserId = (candidate: unknown): candidate is SessionUserId => usersTable.isReadableId(candidate);

        // Read before the session can be invalidated below, which removes
        // it: an impersonation that ends with its session is still
        // reported as ended.
        const impersonationReading = ImpersonationState.read(session, isUserId);
        const recordedImpersonation = impersonationReading.state === "held"
            && AuthLifecycle.isSameUserId(impersonationReading.impersonation.impersonatorId, sessionUserId)
            ? impersonationReading.impersonation
            : null;
        const storedRow = usersTable.isReadableId(sessionUserId) ? await usersTable.findById(sessionUserId) : null;

        if (storedRow === null)
        {
            session.invalidate();

            return AuthLifecycle.endedWithItsSession(recordedImpersonation, SignOutReason.UserGone);
        }

        const establishedStamp = this.establishedStampOf(session, storedRow);

        if (establishedStamp === null)
        {
            await this.services.sessionControl.invalidateUnlessReplacedOrLocked(context);

            return AuthLifecycle.endedWithItsSession(recordedImpersonation, SignOutReason.SessionOutOfDate);
        }

        const sessionUser: IdentifiedUser = { id: sessionUserId, user: UserSnapshot.of(storedRow) };

        if (impersonationReading.state === "absent")
        {
            return {
                sessionUser: sessionUser,
                establishedStamp: establishedStamp,
                impersonation: null,
                impersonationAtStart: null,
                impersonationEndedBy: null,
                signOutReason: null,
            };
        }

        if (recordedImpersonation === null)
        {
            ImpersonationState.remove(session);
            AuthLifecycle.logUnusableImpersonationRecord(session, impersonationReading.state === "invalid");

            return {
                sessionUser: sessionUser,
                establishedStamp: establishedStamp,
                impersonation: null,
                impersonationAtStart: null,
                impersonationEndedBy: null,
                signOutReason: null,
            };
        }

        return await this.loadImpersonation(context, usersTable, sessionUser, establishedStamp, recordedImpersonation);
    }

    /**
     * Checks an impersonation the session records, for one request: it
     * holds while its time limit has not passed, the other user still
     * has a row, and the app's rule still answers `true`. One that
     * holds makes the request act as the other user. One that does not
     * is ended: its record is removed, the values the app stored in
     * the session while it lasted are removed with it, and the session
     * is given a new ID and a new CSRF token, so the request goes on
     * as the impersonator.
     */
    private async loadImpersonation(
        context: Context,
        usersTable: UsersTable,
        impersonator: IdentifiedUser,
        establishedStamp: string,
        recordedImpersonation: ActiveImpersonation
    ): Promise<LoadedSignIn>
    {
        const hasPassedItsLimit = Clock.now().isBefore(recordedImpersonation.endsAt) === false;
        const targetRow = hasPassedItsLimit ? null : await usersTable.findById(recordedImpersonation.userId);
        const target: IdentifiedUser | null = targetRow === null
            ? null
            : { id: targetRow["id"] as SessionUserId, user: UserSnapshot.of(targetRow) };
        const endReason = await this.reasonToEnd(hasPassedItsLimit, impersonator, target);

        if (target !== null && endReason === null)
        {
            return {
                sessionUser: impersonator,
                establishedStamp: establishedStamp,
                impersonation: { details: recordedImpersonation, target: target },
                impersonationAtStart: recordedImpersonation,
                impersonationEndedBy: null,
                signOutReason: null,
            };
        }

        const session = context.session;

        session.flush();
        ImpersonationState.remove(session);
        await this.services.sessionControl.replaceIdAndCsrfToken(context);

        return {
            sessionUser: impersonator,
            establishedStamp: establishedStamp,
            impersonation: null,
            impersonationAtStart: recordedImpersonation,
            impersonationEndedBy: endReason ?? ImpersonationEndReason.UserGone,
            signOutReason: null,
        };
    }

    /** Why an impersonation no longer holds, or `null` while it does. The time limit is judged first, and costs no read. */
    private async reasonToEnd(
        hasPassedItsLimit: boolean,
        impersonator: IdentifiedUser,
        target: IdentifiedUser | null
    ): Promise<ImpersonationEndReason | null>
    {
        if (hasPassedItsLimit)
        {
            return ImpersonationEndReason.TimeLimit;
        }

        if (target === null)
        {
            return ImpersonationEndReason.UserGone;
        }

        return await this.services.impersonationRuleCheck.allows(impersonator, target) ? null : ImpersonationEndReason.RuleRefused;
    }

    /**
     * Refuses a request that would change something when impersonation
     * forbids it: one made while signed in as another user in read-only
     * mode, on a route that does not allow writes, and one that found
     * the impersonation had just ended by itself.
     */
    private refuseWhatImpersonationForbids(context: Context, loadedSignIn: LoadedSignIn): void
    {
        if (AuthLifecycle.METHODS_THAT_CHANGE_NOTHING.has(context.request.method))
        {
            return;
        }

        if (loadedSignIn.sessionUser !== null && loadedSignIn.impersonationEndedBy !== null)
        {
            throw new ImpersonationEndedException();
        }

        if (loadedSignIn.impersonation === null || loadedSignIn.impersonation.details.isReadOnly === false)
        {
            return;
        }

        // The container only uses this class as a lookup token; the cast
        // bridges the strict variance on the constructor signature.
        const writesAllowedMark = AllowWritesWhileImpersonatingMiddleware as unknown as MiddlewareIdentity;

        if (context.matchedRouteMiddleware().includes(writesAllowedMark) === false)
        {
            throw new ImpersonationReadOnlyException();
        }
    }

    /**
     * The stamp the session is established under, when it is the one
     * its user still has, or `null` when the session must be ended. A
     * session with a user and no stamp is one the app attached the user
     * to itself, through `context.session`, and is given the row's
     * stamp. A stamp that is present and is not of a stamp's shape is
     * never read as "none": stored values come from outside the
     * process, and that reading would keep a session alive.
     */
    private establishedStampOf(session: RequestSession, storedRow: StoredUserRow): string | null
    {
        const usersStamp = storedRow["sessionsInvalidatedStamp"] as string;
        const establishedStamp = EstablishedSessionStamp.read(session);

        switch (establishedStamp.state)
        {
            case "absent":
                EstablishedSessionStamp.write(session, usersStamp);

                return usersStamp;
            case "held":
                return establishedStamp.stamp === usersStamp ? usersStamp : null;
            case "invalid":
                log().channel("Auth").warn(
                    "A signed-in session was ended because the sessions-invalidated stamp stored in it is not the " +
                    "text of a UUID, which is what the database writes into the users table's stamp column. The " +
                    "framework copies that value into the session itself when a user signs in, and an app cannot " +
                    "write it through context.session. So either the session's row in the sessions table was changed " +
                    "outside the framework, or the user's stamp column was written by a statement of the app's own " +
                    "with a value the database did not make. The visitor is now a guest and must sign in again.",
                    {
                        sessionId: session.id,
                        userId: session.userId,
                        storedUnder: SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP,
                    }
                );

                return null;
        }
    }

    /**
     * What the loader answers for a request whose session it has just
     * ended, for `signOutReason`: a guest, with the impersonation the
     * session recorded ended with it.
     */
    private static endedWithItsSession(recordedImpersonation: ActiveImpersonation | null, signOutReason: SignOutReason): LoadedSignIn
    {
        return {
            sessionUser: null,
            establishedStamp: null,
            impersonation: null,
            impersonationAtStart: recordedImpersonation,
            impersonationEndedBy: recordedImpersonation === null ? null : ImpersonationEndReason.SessionEnded,
            signOutReason: signOutReason,
        };
    }

    private static logUnusableImpersonationRecord(session: RequestSession, isUnreadable: boolean): void
    {
        log().channel("Auth").warn(
            isUnreadable
                ? "A session's record that its user is signed in as another user could not be read, so it was removed, " +
                    "and the request goes on as the session's own user. The framework writes that record itself, and an " +
                    "app cannot write it through context.session, so the session's row in the sessions table was " +
                    "changed outside the framework."
                : "A session's record that its user is signed in as another user names a different impersonator from " +
                    "the session's own user, so it was removed, and the request goes on as the session's own user. " +
                    "The session's user was changed through context.session while the record was in it, or the " +
                    "session's row in the sessions table was changed outside the framework.",
            {
                sessionId: session.id,
                userId: session.userId,
                storedUnder: SessionFrameworkKeys.AUTH_IMPERSONATION,
            }
        );
    }

    /** Whether two user ids name one user, compared as text, as a `bigint` id read from a session and from a row are. */
    private static isSameUserId(first: SessionUserId, second: SessionUserId): boolean
    {
        return String(first) === String(second);
    }

    /**
     * A session cookie, and every link an auth mail carries, should travel
     * over HTTPS in production.
     */
    private warnOfInsecureApplicationUrl(): void
    {
        if (this.isProductionEnvironment === false || this.applicationUrl === null)
        {
            return;
        }

        if (this.applicationUrl.trim().toLowerCase().startsWith("https://") === false)
        {
            log().channel("Auth").warn(
                "app.url is not an https address, and this app signs users in. In production the session's cookie, and " +
                "every link an auth mail carries, should travel over HTTPS. Set APP_URL to the app's https address."
            );
        }
    }
}
