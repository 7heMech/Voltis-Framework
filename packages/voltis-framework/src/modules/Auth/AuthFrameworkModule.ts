import { AuthLifecycle } from "@voltis/modules/Auth/AuthLifecycle";
import { AuthManager } from "@voltis/modules/Auth/AuthManager";
import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { VerificationCodeStore } from "@voltis/modules/Auth/Codes/VerificationCodeStore";
import type { AuthConfigShape } from "@voltis/modules/Auth/Config/AuthConfig";
import { EmailVerifier } from "@voltis/modules/Auth/EmailVerifier";
import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthConfigMissingError } from "@voltis/modules/Auth/Errors/AuthConfigMissingError";
import { PruneAuthTokensJob } from "@voltis/modules/Auth/FrameworkJobs/PruneAuthTokensJob";
import { SendAuthMailJob } from "@voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { AuthInstallationInspector } from "@voltis/modules/Auth/Install/AuthInstallationInspector";
import { AuthConfigValidator } from "@voltis/modules/Auth/Internal/AuthConfigValidator";
import { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import { AuthLinkAddress } from "@voltis/modules/Auth/Internal/AuthLinkAddress";
import { AuthMailOutbox } from "@voltis/modules/Auth/Internal/AuthMailOutbox";
import { AuthMailReadiness } from "@voltis/modules/Auth/Internal/AuthMailReadiness";
import { AuthMailSender } from "@voltis/modules/Auth/Internal/AuthMailSender";
import { AuthTokenPruner } from "@voltis/modules/Auth/Internal/AuthTokenPruner";
import { AuthTransactionGate } from "@voltis/modules/Auth/Internal/AuthTransactionGate";
import { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { DecoyPasswordHash } from "@voltis/modules/Auth/Internal/DecoyPasswordHash";
import { setGlobalAuthManager } from "@voltis/modules/Auth/Internal/GlobalAuthManagerAccessor";
import { setGlobalEmailVerifier } from "@voltis/modules/Auth/Internal/GlobalEmailVerifierAccessor";
import { setGlobalMagicLinkManager } from "@voltis/modules/Auth/Internal/GlobalMagicLinkManagerAccessor";
import { setGlobalPasswordManager } from "@voltis/modules/Auth/Internal/GlobalPasswordManagerAccessor";
import { EmailAddressChange } from "@voltis/modules/Auth/Internal/EmailAddressChange";
import { GuestRefusal } from "@voltis/modules/Auth/Internal/GuestRefusal";
import { ImpersonationRuleCheck } from "@voltis/modules/Auth/Internal/ImpersonationRuleCheck";
import { AuthenticatedStreamRegistry } from "@voltis/modules/Auth/Internal/AuthenticatedStreamRegistry";
import { PasswordSignIn } from "@voltis/modules/Auth/Internal/PasswordSignIn";
import { RequestSessionControl } from "@voltis/modules/Auth/Internal/RequestSessionControl";
import { SessionChangeReporter } from "@voltis/modules/Auth/Internal/SessionChangeReporter";
import { StoredPasswordCheck } from "@voltis/modules/Auth/Internal/StoredPasswordCheck";
import { UserSessionRevoker } from "@voltis/modules/Auth/Internal/UserSessionRevoker";
import { AuthLinkStore } from "@voltis/modules/Auth/Links/AuthLinkStore";
import { MagicLinkManager } from "@voltis/modules/Auth/MagicLinkManager";
import { AllowWritesWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWritesWhileImpersonatingMiddleware";
import { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import { RefuseWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/RefuseWhileImpersonatingMiddleware";
import { RequireAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
import { RequireGuestMiddleware } from "@voltis/modules/Auth/Middleware/RequireGuestMiddleware";
import { RequireVerifiedEmailMiddleware } from "@voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";
import { PasswordManager } from "@voltis/modules/Auth/PasswordManager";
import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { Events } from "@voltis/modules/Events/Events";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { getGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { getGlobalMailManager, hasGlobalMailManager } from "@voltis/modules/Mail/Internal/GlobalMailManagerAccessor";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { SessionRevocationReporter } from "@voltis/modules/Session/Internal/SessionRevocationReporter";
import { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { SessionFinaliseReport } from "@voltis/modules/Session/Types/SessionFinaliseReport";
import type { SessionRevocationScope } from "@voltis/modules/Session/Types/SessionRevocationScope";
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
 *                   the services, publishes the slots of the `Auth`,
 *                   `Passwords`, `EmailVerification` and `MagicLinks`
 *                   facades, and registers the four services behind
 *                   them, the `AuthLifecycle` that each request's
 *                   `context.auth` is read through, the registry of
 *                   open streams, and the six middleware. It takes the dispatcher the auth events
 *                   go through from the Events module, the hash manager
 *                   from the Hashing module's slot and the mail manager
 *                   from the Mail module's, all of which register
 *                   before this one. Nothing here reaches the database,
 *                   the queue or the session store: each is reached
 *                   through the container, the first time something
 *                   needs it.
 *
 *   - `boot()`      checks that each queue connection `config/auth.ts`
 *                   names is one `config/queue.ts` declares, has the
 *                   session's lifecycle tell this module how each
 *                   request's session was saved, which is what the
 *                   sign-in, sign-out and impersonation events are
 *                   reported from and what open streams are registered
 *                   and ended by, has the session's revocation reporter
 *                   tell it of each revocation, which ends the streams
 *                   of the sessions covered, warns in production when
 *                   the recheck of open streams is turned off, and
 *                   registers the module's two jobs: the one that sends
 *                   a queued auth email, and the hourly prune of
 *                   expired links and codes, which it schedules on a
 *                   database queue connection. The Session and Queue
 *                   modules' services are registered by then, since
 *                   every module registers before any boots.
 *
 *   - `shutdown()`  stops the timer that rechecks open streams and
 *                   forgets them. The server ends the streams
 *                   themselves as it drains.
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

        const applicationUrl = config<string | null>("app.url", null);
        const isProductionEnvironment = config<string>("app.environment", "development") === "production";

        // The Mail module registered before this one, so its manager is
        // in its slot. A kernel booted without it sends no mail, and a
        // call that would send an auth email says so.
        const mailManager = hasGlobalMailManager() ? getGlobalMailManager() : null;

        const database = new AuthDatabaseSource(container);
        const configuredAuth = new ConfiguredAuth(database, sessionUserIdType);
        const transactionGate = new AuthTransactionGate(database);
        const sessionRevoker = new UserSessionRevoker(container, areSessionsEnabled, frameworkEvents);
        const passwordCheck = new StoredPasswordCheck(hashManager, new DecoyPasswordHash(hashManager));
        const linkStore = new AuthLinkStore(configuredAuth, settings.tableNames, sessionUserIdType);
        const codeStore = new VerificationCodeStore(configuredAuth, hashManager, settings.verificationCodesTableName, sessionUserIdType);
        const mailSender = new AuthMailSender(
            configuredAuth,
            linkStore,
            codeStore,
            new AuthLinkAddress(container, settings.pages),
            settings,
            mailManager,
            frameworkEvents
        );
        const mailOutbox = new AuthMailOutbox(configuredAuth, transactionGate, mailSender, container, settings);
        const emailAddressChange = new EmailAddressChange(
            configuredAuth,
            passwordCheck,
            codeStore,
            linkStore,
            mailOutbox,
            frameworkEvents,
            settings
        );
        const impersonationRuleCheck = new ImpersonationRuleCheck(configuredAuth);
        const openStreams = new AuthenticatedStreamRegistry(configuredAuth, impersonationRuleCheck, container, settings.streamRecheckIntervalMs);
        const manager = new AuthManager(
            configuredAuth,
            hashManager,
            transactionGate,
            sessionRevoker,
            frameworkEvents,
            linkStore,
            codeStore,
            settings.tableNames,
            openStreams,
            emailAddressChange,
            new AuthInstallationInspector(
                configuredAuth,
                container,
                settings.tableNames,
                areSessionsEnabled,
                AuthFrameworkModule.hasDefaultMailSender()
            )
        );
        const passwordManager = new PasswordManager(
            configuredAuth,
            hashManager,
            passwordCheck,
            transactionGate,
            linkStore,
            codeStore,
            mailOutbox,
            sessionRevoker,
            settings
        );
        const emailVerifier = new EmailVerifier(configuredAuth, transactionGate, codeStore, mailOutbox, frameworkEvents, settings);
        const magicLinkManager = new MagicLinkManager(configuredAuth, linkStore, mailOutbox, settings);
        const lifecycle = new AuthLifecycle(
            {
                configuredAuth: configuredAuth,
                transactionGate: transactionGate,
                passwordSignIn: new PasswordSignIn(configuredAuth, hashManager, passwordCheck),
                passwordManager: passwordManager,
                magicLinkManager: magicLinkManager,
                emailAddressChange: emailAddressChange,
                sessionRevoker: sessionRevoker,
                sessionControl: new RequestSessionControl(container),
                impersonationRuleCheck: impersonationRuleCheck,
                frameworkEvents: frameworkEvents,
                settings: settings,
            },
            new AuthMailReadiness(
                configuredAuth,
                container,
                settings,
                applicationUrl,
                AuthFrameworkModule.hasDefaultMailSender(),
                isProductionEnvironment
            ),
            areSessionsEnabled,
            applicationUrl,
            isProductionEnvironment
        );
        const guestRefusal = new GuestRefusal(settings.pages.signIn);

        // Published first, so a later module's register or boot hook can
        // use the facades without a container round-trip.
        setGlobalAuthManager(manager);
        setGlobalPasswordManager(passwordManager);
        setGlobalEmailVerifier(emailVerifier);
        setGlobalMagicLinkManager(magicLinkManager);

        // The container only uses each of these classes as a lookup token
        // and never calls `new` on it; the casts bridge the strict
        // variance on the constructor signatures.
        container.registerFrameworkSingleton(AuthManager as unknown as ServiceConstructor<AuthManager>, manager, "AuthManager");
        container.registerFrameworkSingleton(AuthLifecycle as unknown as ServiceConstructor<AuthLifecycle>, lifecycle, "AuthLifecycle");

        container.registerFrameworkSingleton(
            PasswordManager as unknown as ServiceConstructor<PasswordManager>,
            passwordManager,
            "PasswordManager"
        );

        container.registerFrameworkSingleton(
            EmailVerifier as unknown as ServiceConstructor<EmailVerifier>,
            emailVerifier,
            "EmailVerifier"
        );

        container.registerFrameworkSingleton(
            MagicLinkManager as unknown as ServiceConstructor<MagicLinkManager>,
            magicLinkManager,
            "MagicLinkManager"
        );

        // Registered so that `boot()` can hand each to the job that
        // needs it, and so that `auth:prune` can resolve the pruner.
        container.registerFrameworkSingleton(
            AuthMailSender as unknown as ServiceConstructor<AuthMailSender>,
            mailSender,
            "AuthMailSender"
        );

        container.registerFrameworkSingleton(
            AuthTokenPruner as unknown as ServiceConstructor<AuthTokenPruner>,
            new AuthTokenPruner(configuredAuth, linkStore, codeStore, settings),
            "AuthTokenPruner"
        );

        container.registerFrameworkSingleton(
            SessionChangeReporter as unknown as ServiceConstructor<SessionChangeReporter>,
            new SessionChangeReporter(lifecycle, frameworkEvents),
            "SessionChangeReporter"
        );

        // Registered so that `boot()` can connect it to the session's
        // saves and revocations, and `shutdown()` can clear it: one
        // instance of this module serves every boot in the process, so
        // neither hook can keep it in a field.
        container.registerFrameworkSingleton(
            AuthenticatedStreamRegistry as unknown as ServiceConstructor<AuthenticatedStreamRegistry>,
            openStreams,
            "AuthenticatedStreamRegistry"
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

        container.registerFrameworkSingleton(
            RefuseWhileImpersonatingMiddleware as unknown as ServiceConstructor<RefuseWhileImpersonatingMiddleware>,
            new RefuseWhileImpersonatingMiddleware(lifecycle),
            "RefuseWhileImpersonatingMiddleware"
        );

        container.registerFrameworkSingleton(
            AllowWritesWhileImpersonatingMiddleware as unknown as ServiceConstructor<AllowWritesWhileImpersonatingMiddleware>,
            new AllowWritesWhileImpersonatingMiddleware(),
            "AllowWritesWhileImpersonatingMiddleware"
        );
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const settings = AuthSettings.fromConfig(config.getOrFail<AuthConfigShape>("auth"));

        AuthFrameworkModule.requireDeclaredQueueConnection(settings.mailQueueConnectionName, "auth.mail.connection");
        AuthFrameworkModule.requireDeclaredQueueConnection(settings.pruneQueueConnectionName, "auth.prune.queueConnection");

        await AuthFrameworkModule.listenToSessionSaves(container);
        await AuthFrameworkModule.listenToSessionRevocations(container);
        await AuthFrameworkModule.registerFrameworkJobs(container, settings);

        AuthFrameworkModule.warnOfUncheckedStreams(settings);
    }

    public override async shutdown(container: ServiceContainer): Promise<void>
    {
        // Reached through the container this hook is given, never a
        // field: one instance of this module serves every boot in the
        // process. The server ends the streams themselves as it drains;
        // this stops the recheck's timer and forgets them. Users are
        // read through the Database module's connections, which that
        // module drains.
        const openStreamsToken = AuthenticatedStreamRegistry as unknown as ServiceConstructor<AuthenticatedStreamRegistry>;

        if (container.has(openStreamsToken))
        {
            (await container.resolve(openStreamsToken)).clear();
        }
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
        const openStreams = await container.resolve(AuthenticatedStreamRegistry as unknown as ServiceConstructor<AuthenticatedStreamRegistry>);
        const lifecycle = await container.resolve(AuthLifecycle as unknown as ServiceConstructor<AuthLifecycle>);
        const sessionLifecycle = await container.resolve(sessionLifecycleToken);

        // The streams are dealt with first and by a listener of their
        // own: a stream that should end is ended whether or not
        // reporting the events goes on to fail.
        const trackOpenStreams = async function(finalised: SessionFinaliseReport): Promise<void>
        {
            await openStreams.noteSessionSaved(finalised, lifecycle.startedAuthOf(finalised.context));
        };

        const reportSessionSave = async function(finalised: SessionFinaliseReport): Promise<void>
        {
            await reporter.report(finalised);
        };

        sessionLifecycle.addFinaliseListener(trackOpenStreams);
        sessionLifecycle.addFinaliseListener(reportSessionSave);
    }

    /**
     * The open streams of a session end when the session is revoked:
     * by the session manager, as "sign out everywhere" and a password
     * reset do, and by a request's `session.revokeOthers()`. A kernel
     * with no Session module revokes nothing.
     */
    private static async listenToSessionRevocations(container: ServiceContainer): Promise<void>
    {
        const revocationReporterToken = SessionRevocationReporter as unknown as ServiceConstructor<SessionRevocationReporter>;

        if (container.has(revocationReporterToken) === false)
        {
            return;
        }

        const openStreams = await container.resolve(AuthenticatedStreamRegistry as unknown as ServiceConstructor<AuthenticatedStreamRegistry>);
        const endStreamsOfRevokedSessions = function(scope: SessionRevocationScope): void
        {
            openStreams.endStreamsCoveredBy(scope);
        };

        (await container.resolve(revocationReporterToken)).addListener(endStreamsOfRevokedSessions);
    }

    /**
     * Warns once, in production, that the recheck of open streams is
     * turned off. Without it, a signed-in user's stream is ended only
     * by what happens in its own server process, so some streams that
     * should end stay open until their client disconnects.
     */
    private static warnOfUncheckedStreams(settings: AuthSettings): void
    {
        if (settings.streamRecheckIntervalMs !== null || config<string>("app.environment", "development") !== "production")
        {
            return;
        }

        log().channel("Auth").warn(
            "auth.streams.recheckInterval is null, so the open streams of signed-in users are never rechecked. A stream " +
            "is still ended when its session ends in this server process. It is not ended when its session is ended from " +
            "another server process, when deleting its user's sessions fails after a password change or a deletion, or " +
            "when signing in as another user reaches its time limit or its rule stops allowing it. Such a stream stays " +
            "open until its client disconnects or the server stops. Set auth.streams.recheckInterval to a Duration to end " +
            "these streams too."
        );
    }

    /**
     * The module's two jobs, registered here rather than in
     * `register()` because the Queue module, whose registry and
     * schedule they need, registers after this one. A kernel without
     * the Queue module has neither: it sends each auth email inside the
     * call that asks for it, with `auth.mail.queued` off, and runs
     * `auth:prune` by hand.
     *
     * Both are registered whatever the config says, so a job queued
     * under an earlier setting still finds its class. The prune is
     * scheduled hourly, as one entry, only on a queue connection with
     * the database driver, where a worker can run it: a `sync`
     * connection runs each job inside the code that queues it, and has
     * no worker to run a schedule. An hour is the same in every zone,
     * so the entry names UTC rather than depend on the application's
     * own. The schedule is fixed before any of the app's code runs, so
     * the entry is declared whether or not the app goes on to call
     * `Auth.configure()`, and the job does nothing in an app that never
     * does.
     */
    private static async registerFrameworkJobs(container: ServiceContainer, settings: AuthSettings): Promise<void>
    {
        if (container.has(FrameworkJobRegistry) === false || container.has(FrameworkJobQueue) === false)
        {
            return;
        }

        const mailSender = await container.resolve(AuthMailSender as unknown as ServiceConstructor<AuthMailSender>);
        const tokenPruner = await container.resolve(AuthTokenPruner as unknown as ServiceConstructor<AuthTokenPruner>);
        const frameworkJobs = await container.resolve(FrameworkJobRegistry);

        // The container only uses these classes as lookup tokens and
        // never calls `new` on them; the casts bridge the strict variance
        // on the constructor signatures.
        container.registerFrameworkTransientFactory(
            SendAuthMailJob as unknown as ServiceConstructor<SendAuthMailJob>,
            () => new SendAuthMailJob(mailSender),
            "SendAuthMailJob"
        );

        container.registerFrameworkTransientFactory(
            PruneAuthTokensJob as unknown as ServiceConstructor<PruneAuthTokensJob>,
            () => new PruneAuthTokensJob(tokenPruner),
            "PruneAuthTokensJob"
        );

        frameworkJobs.register(container, SendAuthMailJob, "SendAuthMailJob");
        frameworkJobs.register(container, PruneAuthTokensJob, "PruneAuthTokensJob");

        const queueConfig = config.getOrFail<QueueConfigShape>("queue");
        const queueConnectionName = settings.pruneQueueConnectionName ?? queueConfig.default;

        if (queueConfig.connections[queueConnectionName]?.driver !== "database")
        {
            return;
        }

        (await container.resolve(FrameworkJobQueue))
            .schedule("The Auth framework module")
            .job(PruneAuthTokensJob, null, { connection: queueConnectionName })
            .hourly()
            .timezone("UTC");
    }

    /** Whether `config/mail.ts` names a sender for a mail that names none itself. */
    private static hasDefaultMailSender(): boolean
    {
        const defaultSenderAddress = config<unknown>("mail.from.address", null);

        return typeof defaultSenderAddress === "string" && defaultSenderAddress.trim() !== "";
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
