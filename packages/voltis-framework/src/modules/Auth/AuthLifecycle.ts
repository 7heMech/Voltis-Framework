import type { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { AuthNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { AuthNotStartedError } from "@voltis/modules/Auth/Errors/AuthNotStartedError";
import type { AuthMailReadiness } from "@voltis/modules/Auth/Internal/AuthMailReadiness";
import type { AuthTransactionGate } from "@voltis/modules/Auth/Internal/AuthTransactionGate";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { EstablishedSessionCount } from "@voltis/modules/Auth/Internal/EstablishedSessionCount";
import type { PasswordSignIn } from "@voltis/modules/Auth/Internal/PasswordSignIn";
import type { RequestSessionControl } from "@voltis/modules/Auth/Internal/RequestSessionControl";
import type { UserSessionRevoker } from "@voltis/modules/Auth/Internal/UserSessionRevoker";
import { UserSnapshot } from "@voltis/modules/Auth/Internal/UserSnapshot";
import type { MagicLinkManager } from "@voltis/modules/Auth/MagicLinkManager";
import { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import type { PasswordManager } from "@voltis/modules/Auth/PasswordManager";
import { RequestAuth } from "@voltis/modules/Auth/RequestAuth";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { StoredUserRow } from "@voltis/modules/Auth/Types/StoredUserRow";
import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import type { RequestAuthBinding } from "@voltis/modules/Http/Auth/Contracts/RequestAuthBinding";
import type { Context } from "@voltis/modules/Http/Context";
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
 *   whose sessions-invalidated count is not the row's, is invalidated,
 *   and the request goes on as a guest.
 * - **A session another request is changing is not deleted.** A change
 *   of password writes the user's row before its request saves the
 *   session, and holds the session's lock between the two. A request
 *   that reads the session in that time is a guest, and leaves the
 *   session's row and cookie as they are: an out-of-date session is
 *   deleted only while it still holds the ID this request loaded it by
 *   and no other request holds its lock.
 * - **A read that fails is thrown.** Answering as a guest would sign
 *   the visitor out over a fault of the database's.
 * - **The response is marked private to caches,** since what a route in
 *   the web group answers can depend on who asked.
 */
export class AuthLifecycle implements RequestAuthBinding
{
    public static readonly displayName: string = "AuthLifecycle";

    private readonly requestAuths: WeakMap<Context, RequestAuth> = new WeakMap();

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly transactionGate: AuthTransactionGate,
        private readonly passwordSignIn: PasswordSignIn,
        private readonly passwordManager: PasswordManager,
        private readonly magicLinkManager: MagicLinkManager,
        private readonly sessionRevoker: UserSessionRevoker,
        private readonly sessionControl: RequestSessionControl,
        private readonly mailReadiness: AuthMailReadiness,
        private readonly frameworkEvents: FrameworkEventDispatcher,
        private readonly areSessionsEnabled: boolean,
        private readonly applicationUrl: string | null,
        private readonly isProductionEnvironment: boolean
    ) {}

    /**
     * Finds out who is signed in on `context`'s request, for
     * `LoadAuthenticatedUserMiddleware`. One already started is left as
     * it is. With sessions turned off there is nobody to find, and the
     * request is a guest.
     */
    public async start(context: Context): Promise<void>
    {
        if (this.requestAuths.has(context))
        {
            return;
        }

        context.response.forbidSharedCaching();

        const loadedUser = this.areSessionsEnabled ? await this.loadUserOf(context) : null;

        this.requestAuths.set(context, new RequestAuth(
            context,
            this.configuredAuth,
            this.transactionGate,
            this.passwordSignIn,
            this.passwordManager,
            this.magicLinkManager,
            this.sessionRevoker,
            this.sessionControl,
            this.frameworkEvents,
            loadedUser
        ));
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

        if (this.configuredAuth.isConfigured === false)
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
     * The user the request's session belongs to, with their id, or
     * `null` when it belongs to nobody who can still be signed in.
     */
    private async loadUserOf(context: Context): Promise<{ readonly id: SessionUserId; readonly user: AuthUser } | null>
    {
        const session = context.session;
        const sessionUserId = session.userId;

        if (sessionUserId === null)
        {
            return null;
        }

        const usersTable = this.configuredAuth.usersTable("LoadAuthenticatedUserMiddleware");
        const storedRow = usersTable.isReadableId(sessionUserId) ? await usersTable.findById(sessionUserId) : null;

        if (storedRow === null)
        {
            session.invalidate();

            return null;
        }

        if (this.isStillEstablished(session, storedRow) === false)
        {
            await this.sessionControl.invalidateUnlessReplacedOrLocked(context);

            return null;
        }

        return { id: sessionUserId, user: UserSnapshot.of(storedRow) };
    }

    /**
     * Whether the session was established under the count its user
     * still has. A session with a user and no count is one the app
     * attached the user to itself, through `context.session`, and is
     * given the row's count. A count that is present and is not a
     * count is never read as "none": stored values come from outside
     * the process, and that reading would keep a session alive.
     */
    private isStillEstablished(session: RequestSession, storedRow: StoredUserRow): boolean
    {
        const usersCount = storedRow["sessionsInvalidatedCount"] as number;
        const establishedCount = EstablishedSessionCount.read(session);

        switch (establishedCount.state)
        {
            case "absent":
                EstablishedSessionCount.write(session, usersCount);

                return true;
            case "held":
                return establishedCount.count === usersCount;
            case "invalid":
                log().channel("Auth").warn(
                    "A signed-in session was ended because the sessions-invalidated count stored in it is not a whole " +
                    "number of zero or more. The framework writes that value itself when a user signs in, and an app " +
                    "cannot write it through context.session, so the session's row in the sessions table was changed " +
                    "outside the framework: by a statement run against the table, or by an edit made by hand. The " +
                    "visitor is now a guest and must sign in again.",
                    {
                        sessionId: session.id,
                        userId: session.userId,
                        storedUnder: SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_COUNT,
                    }
                );

                return false;
        }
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
