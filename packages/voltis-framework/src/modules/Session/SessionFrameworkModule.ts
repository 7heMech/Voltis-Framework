import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { Events } from "@voltis/modules/Events/Events";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import type { SessionConfigShape } from "@voltis/modules/Session/Config/SessionConfig";
import { SessionCookie } from "@voltis/modules/Session/Cookies/SessionCookie";
import { SessionConfigInvalidError } from "@voltis/modules/Session/Errors/SessionConfigInvalidError";
import { SessionConfigMissingError } from "@voltis/modules/Session/Errors/SessionConfigMissingError";
import { SessionConfigValidator } from "@voltis/modules/Session/Internal/SessionConfigValidator";
import { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import { SessionLockMiddleware } from "@voltis/modules/Session/Middleware/SessionLockMiddleware";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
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
 *                   that starts one and the `SessionLockMiddleware`. It
 *                   takes the dispatcher the session's events go through
 *                   from the Events module, which registers before this
 *                   one. Nothing here reaches the database: the driver is
 *                   built the first time it is needed.
 *
 *   - `boot()`      with sessions on, checks what only the other modules
 *                   can answer: that the database connection the table is
 *                   on exists, and that the app has a cookie jar that will
 *                   encrypt the session's cookie.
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
        const manager = new SessionManager(settings, driverSource);
        // The Events module registered before this one, so its facade is
        // bound here, and this is the only time a framework event
        // dispatcher is handed out: the kernel closes that seam before any
        // application code loads. A kernel booted without the Events
        // module has no listeners, so its session events go nowhere.
        const frameworkEvents = container.has(EventDispatcher)
            ? Events.current().connectFrameworkEvents()
            : FrameworkEventDispatcher.withoutDispatcher();

        const lifecycle = new SessionLifecycle(
            settings,
            driverSource,
            new SessionCookie(settings, isProductionEnvironment),
            frameworkEvents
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
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const settings = SessionSettings.fromConfig(config.getOrFail<SessionConfigShape>("session"));

        if (settings.isEnabled === false)
        {
            return;
        }

        await SessionFrameworkModule.requireDatabaseConnection(container, settings);
        SessionFrameworkModule.requireEncryptedCookie(container, settings);
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // Nothing to close: sessions are stored through the Database
        // module's connections, which that module drains.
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
