import { AuthFrameworkModule } from "@voltis/modules/Auth/AuthFrameworkModule";
import { AuthLifecycle } from "@voltis/modules/Auth/AuthLifecycle";
import { AuthManager } from "@voltis/modules/Auth/AuthManager";
import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import { Events } from "@voltis/modules/Events/Events";
import { EventsFrameworkModule } from "@voltis/modules/Events/EventsFrameworkModule";
import type { HashManager } from "@voltis/modules/Hashing/HashManager";
import { setGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { MailFrameworkModule } from "@voltis/modules/Mail/MailFrameworkModule";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import { QueueFrameworkModule } from "@voltis/modules/Queue/QueueFrameworkModule";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { SessionRevocationReporter } from "@voltis/modules/Session/Internal/SessionRevocationReporter";
import { StoredSessionReader } from "@voltis/modules/Session/Internal/StoredSessionReader";
import { SessionLockMiddleware } from "@voltis/modules/Session/Middleware/SessionLockMiddleware";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import { AuthEventRecording } from "@voltis/modules/Testing/Internal/Auth/AuthEventRecording";
import { authConfig } from "@voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
import { CountingHashManager } from "@voltis/modules/Testing/Internal/Hashing/CountingHashManager";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { InMemoryMailDriver } from "@voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import { RecordingFrameworkJobQueue } from "@voltis/modules/Testing/Internal/Queue/RecordingFrameworkJobQueue";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import type { SessionTestWiringOptions } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/** One tree of the config, as a case writes it. */
type ConfigTree = Readonly<Record<string, unknown>>;

/** How the application the Auth module boots in queues work. */
export const AuthModuleQueue = {
    /** A framework job queue that records each push and queues nothing, with a job registry beside it. */
    Recording: "recording",

    /**
     * The real Queue module, over the `queue` and `database` trees, as a
     * case about the module's schedule needs. `boot()` connects its job
     * runtime, as the module's own `boot()` does, so a `sync` connection
     * runs a job inside the call that queues it.
     */
    Module: "module",

    /** No queue at all, as an application without the Queue module has none. */
    None: "none",
} as const;

export type AuthModuleQueue = typeof AuthModuleQueue[keyof typeof AuthModuleQueue];

/** The config trees the Auth module and its neighbours read; each has a default. */
export type AuthModuleConfigTrees = {
    readonly app?: ConfigTree;
    readonly auth?: ConfigTree;
    readonly database?: ConfigTree;
    readonly queue?: ConfigTree;

    /** The `mail` tree, or `null` to install none, as an application with no `config/mail.ts` has none. */
    readonly mail?: ConfigTree | null;
};

/** What a case states about the application the Auth module boots in. */
export type AuthModuleBootOptions = AuthModuleConfigTrees & {
    /**
     * The container the modules leave their services on: a scanned
     * fixture tree's, with the fake database's manager on it, so the
     * container can build an app's mail classes.
     */
    readonly container: ServiceContainer;

    /** The manager the session's transaction checks ask, and the Auth module's statements run through. */
    readonly databaseManager: DatabaseManager;

    /**
     * The session's options, or `null` for an application with no Session
     * module. The session runs over the in-memory store, and its events go
     * through the application's dispatcher.
     */
    readonly sessions?: Omit<SessionTestWiringOptions, "frameworkEvents" | "databaseManager"> | null;

    /**
     * Whether `session.enabled` is on, in an application that has the
     * Session module. It is, unless a case says otherwise: `false` keeps
     * the session's services on the container, as a real app with
     * sessions turned off in `config/session.ts` has them.
     */
    readonly sessionsEnabled?: boolean;

    /** The hash manager the Hashing module would publish. A counting one at the fixture's settings when omitted. */
    readonly hashManager?: HashManager;

    /** Whether the application has the Mail module, which sends through an in-memory driver. It has, unless a case says otherwise. */
    readonly withMail?: boolean;

    /** How the application queues work. A recording queue when omitted. */
    readonly queueModule?: AuthModuleQueue;

    /** Listeners an application registered, beside the recorder's. */
    readonly registerListeners?: (events: EventRegistrar) => void;

    /** The Auth module to run, for a case that boots one module twice. A new one when omitted. */
    readonly authModule?: AuthFrameworkModule;
};

/** An application whose modules have registered, with what the Auth module built and what a case reads. */
export type RegisteredAuthModule = {
    readonly container: ServiceContainer;
    readonly authModule: AuthFrameworkModule;
    readonly auth: AuthManager;
    readonly lifecycle: AuthLifecycle;
    readonly events: AuthEventRecording;

    /** The session's wiring, or `null` in an application with no Session module. */
    readonly sessions: SessionTestWiring | null;

    /** The driver the default mailer sends through, or `null` in an application with no Mail module. */
    readonly mailDriver: InMemoryMailDriver | null;

    /** The recording queue, or `null` when the application has the real Queue module or none. */
    readonly jobs: RecordingFrameworkJobQueue | null;
};

/**
 * Runs the real Auth framework module in a test, beside the modules it
 * reads, in the order an application's kernel runs them: Events, then
 * the Session module's services over the in-memory store, then Mail,
 * then Auth, then the queue, and only then does Auth boot. A case states
 * the config trees and the container; the sequence lives here, so every
 * suite that needs the module booted runs the same one.
 *
 * The Hashing module is not run: the hash manager a case gives, or a
 * counting one, is published in its slot as the module would publish
 * it. The config repository is the suite's own, installed before each
 * case, and the modules bind global slots, so a suite that uses this
 * resets the framework's globals after each case.
 */
export class AuthModuleBoot
{
    public static readonly displayName: string = "AuthModuleBoot";

    public static readonly DEFAULT_APP_CONFIG: ConfigTree = { environment: "local", url: SessionTestWiring.DEFAULT_APPLICATION_URL };

    public static readonly DEFAULT_DATABASE_CONFIG: ConfigTree = { default: "primary" };

    /** One `sync` queue connection, the default, so booting the module schedules nothing a recording queue would refuse. */
    public static readonly DEFAULT_QUEUE_CONFIG: ConfigTree = {
        default: "sync",
        connections: { sync: { driver: "sync" } },
    };

    /** One mailer, `log`, and a sender, so the module has a sender for every auth email. */
    public static readonly DEFAULT_MAIL_CONFIG: ConfigTree = {
        default: "log",
        from: { address: "hello@example.test" },
        mailers: { log: { driver: "log" } },
    };

    /** The fixture's pages, with each auth email sent inside the call that asks for it. */
    public static readonly DEFAULT_AUTH_CONFIG: ConfigTree = { ...authConfig, mail: { queued: false } };

    /** Sets each config tree on `configRepository`, to the case's or to its default, and leaves `mail` unset when the case gives `null`. */
    public static installConfig(configRepository: ConfigRepository, trees: AuthModuleConfigTrees = {}): void
    {
        configRepository.set("app", trees.app ?? AuthModuleBoot.DEFAULT_APP_CONFIG);
        configRepository.set("auth", trees.auth ?? AuthModuleBoot.DEFAULT_AUTH_CONFIG);
        configRepository.set("database", trees.database ?? AuthModuleBoot.DEFAULT_DATABASE_CONFIG);
        configRepository.set("queue", trees.queue ?? AuthModuleBoot.DEFAULT_QUEUE_CONFIG);

        if (trees.mail !== null)
        {
            configRepository.set("mail", trees.mail ?? AuthModuleBoot.DEFAULT_MAIL_CONFIG);
        }
    }

    /**
     * Installs the config trees and runs each module's `register()`, and
     * stops there: the Auth module has not booted, so it listens to no
     * session save and has registered no job.
     */
    public static async register(configRepository: ConfigRepository, options: AuthModuleBootOptions): Promise<RegisteredAuthModule>
    {
        AuthModuleBoot.installConfig(configRepository, options);
        setGlobalHashManager(options.hashManager ?? CountingHashManager.create());

        const container = options.container;
        const authModule = options.authModule ?? new AuthFrameworkModule();

        new EventsFrameworkModule().register(container);

        const sessions = options.sessions === null
            ? null
            : AuthModuleBoot.registerSessionServices(configRepository, container, options);

        if (sessions === null)
        {
            configRepository.set("session", { enabled: false });
        }

        if (options.withMail !== false)
        {
            new MailFrameworkModule().register(container);
        }

        authModule.register(container);

        const jobs = AuthModuleBoot.registerQueue(container, options.queueModule ?? AuthModuleQueue.Recording);
        const events = AuthEventRecording.listenOn(Events.current(), options.registerListeners);

        return {
            container: container,
            authModule: authModule,
            // The container only uses these classes as lookup tokens, as
            // the module's own registration does.
            auth: await container.resolve(AuthManager as unknown as ServiceConstructor<AuthManager>),
            lifecycle: await container.resolve(AuthLifecycle as unknown as ServiceConstructor<AuthLifecycle>),
            events: events,
            sessions: sessions,
            mailDriver: options.withMail === false || options.mail === null ? null : await AuthModuleBoot.giveDefaultMailerInMemoryDriver(container, options),
            jobs: jobs,
        };
    }

    /**
     * Registers as `register()` does, then runs the Auth module's `boot()`,
     * and connects the real Queue module's job runtime when the case asked
     * for that module.
     */
    public static async boot(configRepository: ConfigRepository, options: AuthModuleBootOptions): Promise<RegisteredAuthModule>
    {
        const registered = await AuthModuleBoot.register(configRepository, options);

        await registered.authModule.boot(registered.container);

        if (options.queueModule === AuthModuleQueue.Module)
        {
            await AuthModuleBoot.connectJobRuntime(registered.container);
        }

        return registered;
    }

    /**
     * Puts the session's services on the container under the type names
     * the Session module registers them under, which is where the Auth
     * module looks for them, and sets the `session` tree it reads.
     */
    private static registerSessionServices(
        configRepository: ConfigRepository,
        container: ServiceContainer,
        options: AuthModuleBootOptions
    ): SessionTestWiring
    {
        const sessions = SessionTestWiring.create({
            ...options.sessions,
            frameworkEvents: Events.current().connectFrameworkEvents(),
            databaseManager: options.databaseManager,
        });

        configRepository.set("session", { enabled: options.sessionsEnabled !== false, userIdType: sessions.settings.userIdType });

        // The container only uses these classes as lookup tokens, as the
        // Session module's own registration does.
        container.registerFrameworkSingleton(
            SessionRevocationReporter as unknown as ServiceConstructor<SessionRevocationReporter>,
            sessions.revocationReporter,
            "SessionRevocationReporter"
        );
        container.registerFrameworkSingleton(
            StoredSessionReader as unknown as ServiceConstructor<StoredSessionReader>,
            sessions.storedSessionReader,
            "StoredSessionReader"
        );
        container.registerFrameworkSingleton(
            SessionManager as unknown as ServiceConstructor<SessionManager>,
            sessions.manager,
            "SessionManager"
        );
        container.registerFrameworkSingleton(
            SessionLifecycle as unknown as ServiceConstructor<SessionLifecycle>,
            sessions.lifecycle,
            "SessionLifecycle"
        );
        container.registerFrameworkSingleton(
            SessionMiddleware as unknown as ServiceConstructor<SessionMiddleware>,
            new SessionMiddleware(sessions.lifecycle),
            "SessionMiddleware"
        );
        container.registerFrameworkSingleton(
            SessionLockMiddleware as unknown as ServiceConstructor<SessionLockMiddleware>,
            new SessionLockMiddleware(sessions.lifecycle),
            "SessionLockMiddleware"
        );
        container.registerFrameworkSingleton(
            VerifyCsrfTokenMiddleware as unknown as ServiceConstructor<VerifyCsrfTokenMiddleware>,
            new VerifyCsrfTokenMiddleware(sessions.originCheck, sessions.settings),
            "VerifyCsrfTokenMiddleware"
        );

        return sessions;
    }

    private static registerQueue(container: ServiceContainer, queue: AuthModuleQueue): RecordingFrameworkJobQueue | null
    {
        if (queue === AuthModuleQueue.Module)
        {
            new QueueFrameworkModule().register(container);

            return null;
        }

        if (queue === AuthModuleQueue.None)
        {
            return null;
        }

        const jobs = new RecordingFrameworkJobQueue();

        jobs.registerOn(container);
        container.registerFrameworkSingleton(FrameworkJobRegistry, new FrameworkJobRegistry(), "FrameworkJobRegistry");

        return jobs;
    }

    /**
     * Connects a job kernel to the queue, as the Queue module's `boot()`
     * does, over the container's job registry and with no exception
     * handlers of the app's. It is built here, outside any request, as it
     * is at boot, so a job it runs carries no request's async context.
     */
    private static async connectJobRuntime(container: ServiceContainer): Promise<void>
    {
        const queues = await container.resolve(QueueManager as unknown as ServiceConstructor<QueueManager>);
        const frameworkJobs = await container.resolve(FrameworkJobRegistry);

        queues.connectJobKernel(JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs }));
    }

    /** Gives the default mailer an in-memory driver, so a case reads every auth email that was sent. */
    private static async giveDefaultMailerInMemoryDriver(container: ServiceContainer, trees: AuthModuleConfigTrees): Promise<InMemoryMailDriver>
    {
        const mail = await container.resolve(MailManager as unknown as ServiceConstructor<MailManager>);
        const defaultMailerName = String((trees.mail ?? AuthModuleBoot.DEFAULT_MAIL_CONFIG)["default"]);
        const driver = new InMemoryMailDriver(defaultMailerName);

        await mail.replaceDriver(defaultMailerName, driver);

        return driver;
    }
}
