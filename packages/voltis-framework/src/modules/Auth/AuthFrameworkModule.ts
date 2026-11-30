import { AuthLifecycle } from "@voltis/modules/Auth/AuthLifecycle";
import { AuthManager } from "@voltis/modules/Auth/AuthManager";
import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import type { AuthConfigShape } from "@voltis/modules/Auth/Config/AuthConfig";
import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthConfigMissingError } from "@voltis/modules/Auth/Errors/AuthConfigMissingError";
import { AuthConfigValidator } from "@voltis/modules/Auth/Internal/AuthConfigValidator";
import { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import { AuthTransactionGate } from "@voltis/modules/Auth/Internal/AuthTransactionGate";
import { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { DecoyPasswordHash } from "@voltis/modules/Auth/Internal/DecoyPasswordHash";
import { setGlobalAuthManager } from "@voltis/modules/Auth/Internal/GlobalAuthManagerAccessor";
import { GuestRefusal } from "@voltis/modules/Auth/Internal/GuestRefusal";
import { PasswordSignIn } from "@voltis/modules/Auth/Internal/PasswordSignIn";
import { SessionChangeReporter } from "@voltis/modules/Auth/Internal/SessionChangeReporter";
import { UserSessionRevoker } from "@voltis/modules/Auth/Internal/UserSessionRevoker";
import { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import { RequireAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
import { RequireGuestMiddleware } from "@voltis/modules/Auth/Middleware/RequireGuestMiddleware";
import { RequireVerifiedEmailMiddleware } from "@voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";
import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { Events } from "@voltis/modules/Events/Events";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { getGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { SessionFinaliseReport } from "@voltis/modules/Session/Types/SessionFinaliseReport";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Config keys this module requires at boot, so a missing
 * `config/auth.ts` fails loud. The pages a browser is sent to are the
 * app's own, and no default could stand in for their addresses.
 */
const REQUIRED_AUTH_CONFIG_KEYS: readonly string[] = [
    "auth.pages",
];

/**
 * Wires the Auth module into the framework:
 *
 *   - `register()`  validates the `auth.*` tree, builds the settings and
 *                   the services, publishes the `Auth` facade's slot,
 *                   and registers the `AuthManager`, the `AuthLifecycle`
 *                   that each request's `context.auth` is read through,
 *                   and the four middleware. It takes the dispatcher
 *                   the auth events go through from the Events module,
 *                   and the hash manager from the Hashing module's
 *                   slot, both of which register before this one.
 *                   Nothing here reaches the database or the session
 *                   store: each is reached through the container, the
 *                   first time something needs it.
 *
 *   - `boot()`      checks that each queue connection `config/auth.ts`
 *                   names is one `config/queue.ts` declares, and has
 *                   the session's lifecycle tell this module how each
 *                   request's session was saved, which is what the
 *                   sign-in and sign-out events are reported from. The
 *                   Session module's services are registered by then,
 *                   since every module registers before any boots.
 *
 *   - `shutdown()`  has nothing to close.
 *
 * The app names its users table itself, with `Auth.configure()`, as its
 * own modules boot. Until it has, nothing is read or written.
 */
export class AuthFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "AuthFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_AUTH_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new AuthConfigMissingError(requiredKey);
            }
        }

        const authConfig = config.getOrFail<AuthConfigShape>("auth");

        AuthConfigValidator.validate(authConfig);

        const settings = AuthSettings.fromConfig(authConfig);

        // The Events module registered before this one, so its facade is
        // bound here. A kernel booted without it has no listeners, so
        // the auth events go nowhere.
        const frameworkEvents = container.has(EventDispatcher)
            ? Events.current().connectFrameworkEvents()
            : FrameworkEventDispatcher.withoutDispatcher();

        // Handed over once, here, and never read through the Hash facade:
        // a test that rebinds the facade does not change what auth hashes
        // with.
        const hashManager = getGlobalHashManager();

        // Both come from `config/session.ts`, which the Session module
        // validated as it registered. A kernel with no Session module
        // keeps no sessions, so nobody is ever signed in.
        const sessionManagerToken = SessionManager as unknown as ServiceConstructor<SessionManager>;
        const areSessionsEnabled = container.has(sessionManagerToken) && config<boolean>("session.enabled", true);
        const sessionUserIdType = config<UserIdType>("session.userIdType", UserIdType.Bigint);

        const database = new AuthDatabaseSource(container);
        const configuredAuth = new ConfiguredAuth(database, sessionUserIdType);
        const transactionGate = new AuthTransactionGate(database);
        const manager = new AuthManager(
            configuredAuth,
            hashManager,
            transactionGate,
            new UserSessionRevoker(container, areSessionsEnabled),
            frameworkEvents
        );
        const lifecycle = new AuthLifecycle(
            configuredAuth,
            transactionGate,
            new PasswordSignIn(configuredAuth, hashManager, new DecoyPasswordHash(hashManager)),
            frameworkEvents,
            areSessionsEnabled,
            config<string | null>("app.url", null),
            config<string>("app.environment", "development") === "production"
        );
        const guestRefusal = new GuestRefusal(settings.pages.signIn);

        // Published first, so a later module's register or boot hook can
        // use the facade without a container round-trip.
        setGlobalAuthManager(manager);

        // The container only uses each of these classes as a lookup token
        // and never calls `new` on it; the casts bridge the strict
        // variance on the constructor signatures.
        container.registerFrameworkSingleton(AuthManager as unknown as ServiceConstructor<AuthManager>, manager, "AuthManager");
        container.registerFrameworkSingleton(AuthLifecycle as unknown as ServiceConstructor<AuthLifecycle>, lifecycle, "AuthLifecycle");

        container.registerFrameworkSingleton(
            SessionChangeReporter as unknown as ServiceConstructor<SessionChangeReporter>,
            new SessionChangeReporter(lifecycle, frameworkEvents),
            "SessionChangeReporter"
        );

        container.registerFrameworkSingleton(
            LoadAuthenticatedUserMiddleware as unknown as ServiceConstructor<LoadAuthenticatedUserMiddleware>,
            new LoadAuthenticatedUserMiddleware(lifecycle),
            "LoadAuthenticatedUserMiddleware"
        );

        container.registerFrameworkSingleton(
            RequireAuthenticatedUserMiddleware as unknown as ServiceConstructor<RequireAuthenticatedUserMiddleware>,
            new RequireAuthenticatedUserMiddleware(lifecycle, guestRefusal),
            "RequireAuthenticatedUserMiddleware"
        );

        container.registerFrameworkSingleton(
            RequireGuestMiddleware as unknown as ServiceConstructor<RequireGuestMiddleware>,
            new RequireGuestMiddleware(lifecycle, settings.pages.home),
            "RequireGuestMiddleware"
        );

        container.registerFrameworkSingleton(
            RequireVerifiedEmailMiddleware as unknown as ServiceConstructor<RequireVerifiedEmailMiddleware>,
            new RequireVerifiedEmailMiddleware(lifecycle, guestRefusal, settings.pages.verifyEmail),
            "RequireVerifiedEmailMiddleware"
        );
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const settings = AuthSettings.fromConfig(config.getOrFail<AuthConfigShape>("auth"));

        AuthFrameworkModule.requireDeclaredQueueConnection(settings.mailQueueConnectionName, "auth.mail.connection");
        AuthFrameworkModule.requireDeclaredQueueConnection(settings.pruneQueueConnectionName, "auth.prune.queueConnection");

        await AuthFrameworkModule.listenToSessionSaves(container);
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // Nothing to close: users are read through the Database
        // module's connections, which that module drains.
    }

    /**
     * A sign-in and a sign-out are reported from the end of the
     * session's own save, so no event is dispatched for a session that
     * was never saved. A kernel with no Session module has no save to
     * listen to, and nobody to report.
     */
    private static async listenToSessionSaves(container: ServiceContainer): Promise<void>
    {
        const sessionLifecycleToken = SessionLifecycle as unknown as ServiceConstructor<SessionLifecycle>;

        if (container.has(sessionLifecycleToken) === false)
        {
            return;
        }

        const reporter = await container.resolve(SessionChangeReporter as unknown as ServiceConstructor<SessionChangeReporter>);
        const reportSessionSave = async function(finalised: SessionFinaliseReport): Promise<void>
        {
            await reporter.report(finalised);
        };

        (await container.resolve(sessionLifecycleToken)).addFinaliseListener(reportSessionSave);
    }

    /**
     * A queue connection named in `config/auth.ts` must be one
     * `config/queue.ts` declares, or the work put on it would have
     * nowhere to go. An app with no `config/queue.ts` has no queue, and
     * names none.
     */
    private static requireDeclaredQueueConnection(queueConnectionName: string | null, configKeyPath: string): void
    {
        if (queueConnectionName === null || config.has("queue.connections") === false)
        {
            return;
        }

        const queueConnections = config.getOrFail<QueueConfigShape>("queue").connections;

        if (Object.hasOwn(queueConnections, queueConnectionName) === false)
        {
            throw new AuthConfigInvalidError(
                configKeyPath,
                `names a queue connection that config/queue.ts does not declare. It declares: ${Object.keys(queueConnections).join(", ")}.`
            );
        }
    }
}
