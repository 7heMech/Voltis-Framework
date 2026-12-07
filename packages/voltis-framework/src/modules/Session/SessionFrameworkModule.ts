import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { Events } from "@voltis/modules/Events/Events";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import type { SessionConfigShape } from "@voltis/modules/Session/Config/SessionConfig";
import { SessionCookie } from "@voltis/modules/Session/Cookies/SessionCookie";
import { CsrfOriginCheck } from "@voltis/modules/Session/Csrf/CsrfOriginCheck";
import { SessionConfigInvalidError } from "@voltis/modules/Session/Errors/SessionConfigInvalidError";
import { SessionConfigMissingError } from "@voltis/modules/Session/Errors/SessionConfigMissingError";
import { PruneExpiredSessionsJob } from "@voltis/modules/Session/FrameworkJobs/PruneExpiredSessionsJob";
import { SessionConfigValidator } from "@voltis/modules/Session/Internal/SessionConfigValidator";
import { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import { SessionRevocationReporter } from "@voltis/modules/Session/Internal/SessionRevocationReporter";
import { StoredSessionReader } from "@voltis/modules/Session/Internal/StoredSessionReader";
import { SessionLockMiddleware } from "@voltis/modules/Session/Middleware/SessionLockMiddleware";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import { SessionSettings } from "@voltis/modules/Session/SessionSettings";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Config keys this module requires at boot, so a missing `config/session.ts`
 * fails loud rather than quietly running with a cookie name and a store the
 * app never chose.
 */
const REQUIRED_SESSION_CONFIG_KEYS: readonly string[] = [
    "session.driver",
    "session.cookie.name",
];

/**
 * Wires the Session module into the framework:
 *
 *   - `register()`  validates the `session.*` tree, builds the settings,
 *                   and registers the `SessionManager`, the
 *                   `SessionLifecycle` the HTTP kernel finalises each
 *                   request's session through, the `SessionMiddleware`
 *                   that starts one, the `SessionLockMiddleware` and the
 *                   `VerifyCsrfTokenMiddleware`. The CSRF check judges
 *                   where a request came from against `app.url`, read
 *                   here. It takes the dispatcher the session's events go
 *                   through from the Events module, which registers
 *                   before this one. Nothing here reaches the database:
 *                   the driver is built the first time it is needed.
 *
 *   - `boot()`      with sessions on, checks what only the other modules
 *                   can answer: that the database connection the table is
 *                   on exists, and that the app has a cookie jar that will
 *                   encrypt the session's cookie. It then registers the
 *                   framework's prune of expired sessions with the queue,
 *                   and schedules it hourly while sessions are on.
 *
 *   - `shutdown()`  has nothing to close: the Database module owns the
 *                   connections sessions are stored through.
 */
export class SessionFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "SessionFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_SESSION_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new SessionConfigMissingError(requiredKey);
            }
        }

        const sessionConfig = config.getOrFail<SessionConfigShape>("session");
        const isProductionEnvironment = config<string>("app.environment", "development") === "production";

        SessionConfigValidator.validate(sessionConfig, isProductionEnvironment);

        const settings = SessionSettings.fromConfig(sessionConfig);
        const driverSource = new SessionDriverSource(container, settings);
        // The Events module registered before this one, so its facade is
        // bound here, and this is the only time a framework event
        // dispatcher is handed out: the kernel closes that seam before any
        // application code loads. A kernel booted without the Events
        // module has no listeners, so its session events go nowhere.
        const frameworkEvents = container.has(EventDispatcher)
            ? Events.current().connectFrameworkEvents()
            : FrameworkEventDispatcher.withoutDispatcher();

        // `app.url` comes from `config/app.ts`, which is loaded before any
        // module registers. The HTTP module's boot refuses one that is
        // missing or malformed, and with the empty opt-out no `Origin`
        // header can be matched.
        const originCheck = new CsrfOriginCheck(config<string | null>("app.url", null));

        const revocationReporter = new SessionRevocationReporter(frameworkEvents);
        const manager = new SessionManager(settings, driverSource, revocationReporter);
        const lifecycle = new SessionLifecycle(
            settings,
            driverSource,
            new SessionCookie(settings, isProductionEnvironment),
            frameworkEvents,
            originCheck,
            revocationReporter
        );

        // The two that follow are how another framework module reaches
        // stored sessions outside a request: to be told of a revocation,
        // and to read a stored session.
        container.registerFrameworkSingleton(
            SessionRevocationReporter as unknown as ServiceConstructor<SessionRevocationReporter>,
            revocationReporter,
            "SessionRevocationReporter"
        );
        container.registerFrameworkSingleton(
            StoredSessionReader as unknown as ServiceConstructor<StoredSessionReader>,
            new StoredSessionReader(settings, driverSource),
            "StoredSessionReader"
        );

        container.registerFrameworkSingleton(
            SessionManager as unknown as ServiceConstructor<SessionManager>,
            manager,
            "SessionManager"
        );

        container.registerFrameworkSingleton(
            SessionLifecycle as unknown as ServiceConstructor<SessionLifecycle>,
            lifecycle,
            "SessionLifecycle"
        );

        container.registerFrameworkSingleton(
            SessionMiddleware as unknown as ServiceConstructor<SessionMiddleware>,
            new SessionMiddleware(lifecycle),
            "SessionMiddleware"
        );

        container.registerFrameworkSingleton(
            SessionLockMiddleware as unknown as ServiceConstructor<SessionLockMiddleware>,
            new SessionLockMiddleware(lifecycle),
            "SessionLockMiddleware"
        );

        container.registerFrameworkSingleton(
            VerifyCsrfTokenMiddleware as unknown as ServiceConstructor<VerifyCsrfTokenMiddleware>,
            new VerifyCsrfTokenMiddleware(originCheck, settings),
            "VerifyCsrfTokenMiddleware"
        );
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const settings = SessionSettings.fromConfig(config.getOrFail<SessionConfigShape>("session"));

        if (settings.isEnabled)
        {
            await SessionFrameworkModule.requireDatabaseConnection(container, settings);
            SessionFrameworkModule.requireEncryptedCookie(container, settings);
        }

        await SessionFrameworkModule.registerPruneJob(container, settings);
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // Nothing to close: sessions are stored through the Database
        // module's connections, which that module drains.
    }

    /**
     * The framework's own prune of expired sessions, registered here rather
     * than in `register()` because the Queue module, whose registry and
     * schedule it needs, registers after this one. A kernel without the
     * Queue module has neither, and runs `session:prune` by hand instead.
     *
     * The job is registered whether or not sessions are on, so a run queued
     * before they were turned off still finds its class. It is scheduled
     * hourly, as one entry, only while sessions are on and only on a queue
     * connection with the database driver, where a worker can run it: a
     * `sync` connection runs each job inside the code that queues it, and
     * has no worker to run a schedule. An hour is the same in every
     * zone, so the entry names UTC rather than depend on the application's
     * own.
     */
    private static async registerPruneJob(container: ServiceContainer, settings: SessionSettings): Promise<void>
    {
        if (container.has(FrameworkJobRegistry) === false || container.has(FrameworkJobQueue) === false)
        {
            return;
        }

        const manager = await container.resolve(SessionManager);

        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        container.registerFrameworkTransientFactory(
            PruneExpiredSessionsJob as unknown as ServiceConstructor<PruneExpiredSessionsJob>,
            () => new PruneExpiredSessionsJob(manager),
            "PruneExpiredSessionsJob"
        );

        (await container.resolve(FrameworkJobRegistry)).register(container, PruneExpiredSessionsJob, "PruneExpiredSessionsJob");

        if (settings.isEnabled === false)
        {
            return;
        }

        const queueConfig = config.getOrFail<QueueConfigShape>("queue");
        const queueConnectionName = settings.pruneQueueConnectionName ?? queueConfig.default;
        const queueConnection = queueConfig.connections[queueConnectionName];

        if (queueConnection === undefined)
        {
            throw new SessionConfigInvalidError(
                "session.prune.queueConnection",
                `names '${queueConnectionName}', which config/queue.ts does not declare. It declares: ` +
                `${Object.keys(queueConfig.connections).join(", ")}.`
            );
        }

        if (queueConnection.driver !== "database")
        {
            return;
        }

        (await container.resolve(FrameworkJobQueue))
            .schedule("The Session framework module")
            .job(PruneExpiredSessionsJob, null, { connection: queueConnectionName })
            .hourly()
            .timezone("UTC");
    }

    /**
     * Sessions are stored in a database, so an app with none has to turn
     * them off: a session that could never be stored should fail the boot,
     * not the first request that writes to it.
     */
    private static async requireDatabaseConnection(container: ServiceContainer, settings: SessionSettings): Promise<void>
    {
        const configuredNames = container.has(DatabaseManager)
            ? (await container.resolve(DatabaseManager)).configuredConnectionNames()
            : [];
        const connectionName = settings.connectionName ?? config<string | null>("database.default", null);

        if (connectionName === null)
        {
            throw new SessionConfigInvalidError(
                "session.enabled",
                "sessions are on, but config/database.ts names no default connection for them to be stored through. " +
                "Name a connection in session.connection, or set session.enabled to false if this app keeps no sessions."
            );
        }

        if (configuredNames.includes(connectionName) === false)
        {
            throw new SessionConfigInvalidError(
                settings.connectionName === null ? "database.default" : "session.connection",
                `names '${connectionName}', which config/database.ts does not declare. It declares: ` +
                `${configuredNames.length === 0 ? "(none)" : configuredNames.join(", ")}.`
            );
        }
    }

    /**
     * The session's cookie is always encrypted. The cookie jar writes a
     * cookie plain, with only a warning, when the app has no cookie jar with
     * encryption behind it, or when encryption is off for every cookie or
     * for this one's name, so all three are refused here.
     */
    private static requireEncryptedCookie(container: ServiceContainer, settings: SessionSettings): void
    {
        if (container.has(CookieManager as unknown as ServiceConstructor<CookieManager>) === false)
        {
            throw new SessionConfigInvalidError(
                "session.enabled",
                "sessions are on, but this app has no cookie jar to encrypt the session's cookie: the HTTP module, which " +
                "registers it, is not among the app's framework modules. Set session.enabled to false, or add the HTTP module."
            );
        }

        if (config<boolean>("http.cookies.encrypt", true) === false)
        {
            throw new SessionConfigInvalidError(
                "http.cookies.encrypt",
                "is false, which would send the session's cookie unencrypted. Turn cookie encryption on, " +
                "or set session.enabled to false."
            );
        }

        if (config<readonly string[]>("http.cookies.except", []).includes(settings.cookieName))
        {
            throw new SessionConfigInvalidError(
                "http.cookies.except",
                `lists '${settings.cookieName}', the session's cookie, which would send it unencrypted. Remove it from the list.`
            );
        }
    }
}
