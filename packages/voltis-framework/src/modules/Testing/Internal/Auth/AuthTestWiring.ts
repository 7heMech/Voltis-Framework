import { afterEach, beforeEach } from "bun:test";
import { fileURLToPath } from "node:url";
import type { AuthFrameworkModule } from "@voltis/modules/Auth/AuthFrameworkModule";
import type { AuthLifecycle } from "@voltis/modules/Auth/AuthLifecycle";
import type { AuthManager } from "@voltis/modules/Auth/AuthManager";
import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import { RequireAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
import type { AuthMailClasses } from "@voltis/modules/Auth/Types/AuthMailClasses";
import type { ImpersonationRule } from "@voltis/modules/Auth/Types/ImpersonationRule";
import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { RouteDefinitionBuilder } from "@voltis/modules/Http/Routing/RouteDefinitionBuilder";
import type { RouteContext, RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { AccountsEmailChangeCodeMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsEmailChangeCodeMail";
import { AccountsEmailChangeNoticeMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsEmailChangeNoticeMail";
import { AccountsEmailVerificationMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsEmailVerificationMail";
import { AccountsFirstPasswordMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsFirstPasswordMail";
import { AccountsMagicLinkMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsMagicLinkMail";
import { AccountsPasswordResetMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsPasswordResetMail";
import type { AuthEventRecording } from "@voltis/modules/Testing/Internal/Auth/AuthEventRecording";
import { AuthModuleBoot, AuthModuleQueue } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import type { AuthModuleConfigTrees } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { SignedInClient } from "@voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { TestUsersTableForm } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { CountingHashManager } from "@voltis/modules/Testing/Internal/Hashing/CountingHashManager";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { InMemoryMailDriver } from "@voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import type { RecordingFrameworkJobQueue } from "@voltis/modules/Testing/Internal/Queue/RecordingFrameworkJobQueue";
import type { InMemorySessionDriver } from "@voltis/modules/Testing/Internal/Session/InMemorySessionDriver";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SessionTestWiring, SessionTestWiringOptions } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/** What a case may change about the wiring; everything else is the default below. */
export type AuthTestWiringOptions = AuthModuleConfigTrees & {
    /**
     * The session's options. A case that names a `userIdType` here is
     * given the form of the users table with that key. `null` for an
     * application with no Session module.
     */
    readonly sessions?: Omit<SessionTestWiringOptions, "frameworkEvents" | "databaseManager" | "applicationUrl"> | null;

    /** The users table `Auth.configure()` is given. The test table with the session's key type when omitted. */
    readonly usersTable?: TestUsersTableForm;

    /** The rows the fake database holds in the users table, keyed as the database stores them (`TestUsersTable.heldRow()`). */
    readonly heldUsers?: readonly DatabaseRow[];

    /** The mail classes `Auth.configure()` is given. All six of the fixture app's when omitted. */
    readonly mailClasses?: AuthMailClasses;

    /** The rule `Auth.configure()` is given for who may sign in as another user. None when omitted. */
    readonly allowImpersonationWhen?: ImpersonationRule;

    /** Whether the app calls `Auth.configure()`. It does, unless a case says otherwise. */
    readonly configuresAuth?: boolean;

    /** Whether the application has the Mail module. It has, unless a case says otherwise. */
    readonly withMail?: boolean;

    /** How the application queues work. A recording queue when omitted. */
    readonly queueModule?: AuthModuleQueue;

    /** Listeners an application registered, beside the event recorder's. */
    readonly registerListeners?: (events: EventRegistrar) => void;

    /** The fake database's own options, such as the `database.transactions` settings. Its defaults when omitted. */
    readonly fakeDatabase?: FakeOrmDatabaseOptions;

    /** Whether a form may name the method its request is handled as (`http.allowMethodSpoofing`). Off when omitted. */
    readonly allowMethodSpoofing?: boolean;

    /** Whether each request is given an id, as the server gives one when `http.requestId.enabled` is on. None when omitted. */
    readonly givesRequestIds?: boolean;
};

/**
 * The Auth module wired as a booted app wires it, for the module's
 * integration tests: the real `AuthFrameworkModule` registered and
 * booted through `AuthModuleBoot`, beside the Events and Mail modules and
 * the session's services, over the fake ORM database, which holds the
 * users table's rows, on a container scanned from the `auth-app` fixture,
 * which holds the app's six auth mail classes. `Auth.configure()` has
 * been called with the test users table and those classes.
 *
 * Every request runs through a real HTTP kernel with the auth binding,
 * as a server runs it: `webRoute()` registers a route behind the web
 * group's middleware (the session, the CSRF check, the loader), and
 * `authRoute()` one that also needs a signed-in user. `client()` hands
 * out a `SignedInClient`, which keeps its session cookie and the CSRF
 * token the last answer carried, and `signInRoute()` registers the route
 * most cases sign a user in through.
 *
 * The fake database answers a statement from the rows it holds by the
 * statement's first comparison only, and changes nothing an UPDATE or a
 * DELETE sends (see `FakeOrmDatabase`). A case whose truth is in what
 * Postgres makes of a statement scripts that statement's answer, and the
 * live tier shows the same behaviour against a real database.
 *
 * `create()` installs a capturing logger, read as `log`. A record
 * reaches it once the logger hands it on, so a case awaits
 * `flushTestLogger()` before reading it, and a debug record is logged
 * only once the case lowers the logger's level (and its framework
 * level, for a framework channel) to debug. The calling
 * describe block runs `installIsolation()`, which freezes the clock and
 * binds an encryption manager before each case, and releases every
 * wiring made in the case and resets the framework's globals after it.
 */
export class AuthTestWiring
{
    public static readonly displayName: string = "AuthTestWiring";

    /** The app's address, `app.url`, which is also the origin every request is sent to. */
    public static readonly APPLICATION_URL: string = SessionKernelHarness.APPLICATION_URL;

    /** The moment the clock is frozen at by `installIsolation()`. */
    public static readonly FROZEN_AT: Instant = TestUsersTable.STORED_AT;

    /** The path `signInRoute()` registers its route at, and `signedInClient()` signs in through. */
    public static readonly SIGN_IN_PATH: string = "/sign-in";

    /** The six mail classes of the fixture app, one for each auth email. */
    public static readonly FIXTURE_MAIL_CLASSES: AuthMailClasses = {
        passwordReset: AccountsPasswordResetMail,
        firstPassword: AccountsFirstPasswordMail,
        emailVerification: AccountsEmailVerificationMail,
        magicLink: AccountsMagicLinkMail,
        emailChangeCode: AccountsEmailChangeCodeMail,
        emailChangeNotice: AccountsEmailChangeNoticeMail,
    };

    private static readonly FIXTURE_ROOT: string = fileURLToPath(new URL("../../../Auth/tests/fixtures/auth-app", import.meta.url));

    /** The fixture app's scan, made once per process: the files never change while the suite runs. */
    private static fixtureScan: Promise<ScannedFixtureTree> | null = null;

    /** Every wiring made since the last teardown, released after each case. */
    private static readonly madeWirings: AuthTestWiring[] = [];

    private constructor(
        public readonly configRepository: ConfigRepository,
        public readonly database: FakeOrmDatabase,
        public readonly container: ServiceContainer,
        public readonly authModule: AuthFrameworkModule,
        public readonly auth: AuthManager,
        public readonly lifecycle: AuthLifecycle,
        public readonly events: AuthEventRecording,
        public readonly sessions: SessionTestWiring | null,
        private readonly inMemoryMailDriver: InMemoryMailDriver | null,
        private readonly recordingJobs: RecordingFrameworkJobQueue | null,
        public readonly hashes: CountingHashManager,
        public readonly log: CapturingTransport,
        public readonly harness: SessionKernelHarness
    ) {}

    /** Builds the wiring, registers and boots the modules, and configures auth unless a case says otherwise. */
    public static async create(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
    {
        const configRepository = installTestConfigRepository();
        const capturingLogger = installCapturingLogger();
        const database = FakeOrmDatabase.bind(options.fakeDatabase ?? {});
        const container = (await AuthTestWiring.scanFixture()).createContainer();
        const hashes = CountingHashManager.create();

        if (options.heldUsers !== undefined)
        {
            database.hold(TestUsersTable.TABLE_NAME, options.heldUsers);
        }

        // The container only uses the class as a lookup token, as the
        // Database module's own registration does.
        container.registerFrameworkSingleton(
            DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
            database.manager,
            "DatabaseManager"
        );

        const registered = await AuthModuleBoot.boot(configRepository, {
            ...options,
            container: container,
            databaseManager: database.manager,
            sessions: options.sessions === null ? null : { ...options.sessions, applicationUrl: AuthTestWiring.APPLICATION_URL },
            hashManager: hashes,
            queueModule: options.queueModule ?? AuthModuleQueue.Recording,
        });

        const harness = SessionKernelHarness.create({
            container: container,
            authBinding: registered.lifecycle,
            ...(registered.sessions === null ? {} : { wiring: registered.sessions }),
            ...(options.allowMethodSpoofing === undefined ? {} : { allowMethodSpoofing: options.allowMethodSpoofing }),
            ...(options.givesRequestIds === undefined ? {} : { givesRequestIds: options.givesRequestIds }),
        });

        if (registered.sessions !== null)
        {
            harness.plainRoute("GET", SignedInClient.CSRF_TOKEN_PATH, AuthTestWiring.makeCsrfToken)
                .middleware(SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware);
        }

        if (options.configuresAuth !== false)
        {
            registered.auth.configure({
                users: TestUsersTable.forAuthConfigure(options.usersTable ?? TestUsersTable.withKey(registered.sessions?.settings.userIdType ?? UserIdType.Bigint)),
                mail: options.mailClasses ?? AuthTestWiring.FIXTURE_MAIL_CLASSES,
                ...(options.allowImpersonationWhen === undefined ? {} : { allowImpersonationWhen: options.allowImpersonationWhen }),
            });
        }

        const wiring = new AuthTestWiring(
            configRepository,
            database,
            container,
            registered.authModule,
            registered.auth,
            registered.lifecycle,
            registered.events,
            registered.sessions,
            registered.mailDriver,
            registered.jobs,
            hashes,
            capturingLogger.transport,
            harness
        );

        AuthTestWiring.madeWirings.push(wiring);

        return wiring;
    }

    /**
     * The fixture app's mail classes without the ones `leftOut` names, as
     * an app that named no class for those emails has them.
     */
    public static mailClassesWithout(...leftOut: readonly (keyof AuthMailClasses)[]): AuthMailClasses
    {
        return Object.fromEntries(
            Object.entries(AuthTestWiring.FIXTURE_MAIL_CLASSES).filter(([declarationKey]) => leftOut.includes(declarationKey as keyof AuthMailClasses) === false)
        ) as AuthMailClasses;
    }

    /**
     * Freezes the clock at `FROZEN_AT` and binds an encryption manager
     * before each case of the calling describe block, and after it
     * releases every wiring the case made and resets the framework's
     * globals, the config among them.
     */
    public static installIsolation(): void
    {
        beforeEach(() =>
        {
            Lockbox.bind(makeEncryptionManager());
            Clock.bind(new FrozenClock(AuthTestWiring.FROZEN_AT));
        });

        afterEach(async () =>
        {
            const wirings = AuthTestWiring.madeWirings.splice(0);

            for (const wiring of wirings)
            {
                await wiring.authModule.shutdown(wiring.container);
                await wiring.database.release();
            }

            resetFrameworkGlobals();
        });
    }

    /** The driver the default mailer sent through. Fails loud in an application with no Mail module. */
    public get mailDriver(): InMemoryMailDriver
    {
        if (this.inMemoryMailDriver === null)
        {
            throw new Error("The wiring was built with no Mail module, so no mail was sent.");
        }

        return this.inMemoryMailDriver;
    }

    /** The session's services, for a case that seeds a session or reads its settings. Fails loud in an application with no Session module. */
    public get sessionWiring(): SessionTestWiring
    {
        if (this.sessions === null)
        {
            throw new Error("The wiring was built with no Session module, so it keeps no sessions.");
        }

        return this.sessions;
    }

    /** The in-memory store the sessions are kept in. Fails loud in an application with no Session module. */
    public get sessionStore(): InMemorySessionDriver
    {
        return this.sessionWiring.driver;
    }

    /** How many sessions the store holds for the user whose id is `userId`, compared as text, as the store keeps it. */
    public storedSessionCountOf(userId: number | string): number
    {
        return this.sessionStore.storedRecords().filter((record) => String(record.userId) === String(userId)).length;
    }

    /** The recording job queue. Fails loud when the wiring was built with the real Queue module or none. */
    public get jobs(): RecordingFrameworkJobQueue
    {
        if (this.recordingJobs === null)
        {
            throw new Error("The wiring was built without the recording queue, so no push was recorded.");
        }

        return this.recordingJobs;
    }

    /** Registers a route behind the web group's middleware: the session and the CSRF check when sessions are on, then the loader. */
    public webRoute(method: string, path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        const builder = this.harness.plainRoute(method, path, handler);

        return this.sessions === null
            ? builder.middleware(LoadAuthenticatedUserMiddleware)
            : builder.middleware(SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware);
    }

    /** Registers a route behind the web group's middleware and the auth group's, so a guest is refused. */
    public authRoute(method: string, path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        return this.webRoute(method, path, handler).middleware(RequireAuthenticatedUserMiddleware);
    }

    /**
     * Registers the sign-in route at `SIGN_IN_PATH`, behind the web
     * group's middleware: it signs in with the address and password the
     * JSON body posts, through `context.auth.authenticate()`, and answers
     * with the user's id as text.
     */
    public signInRoute(): RouteDefinitionBuilder
    {
        return this.webRoute("POST", AuthTestWiring.SIGN_IN_PATH, AuthTestWiring.signInWithPostedCredentials);
    }

    /** A client that keeps its session cookie and the CSRF token each answer carries. */
    public client(): SignedInClient
    {
        return SignedInClient.over(this.harness);
    }

    /**
     * A client signed in as the user with `emailAddress` and `password`,
     * through the route `signInRoute()` registers. Fails loud when the
     * sign-in is answered with anything but a `200`.
     */
    public async signedInClient(emailAddress: string, password: string): Promise<SignedInClient>
    {
        const client = this.client();
        const sent = await client.signIn(AuthTestWiring.SIGN_IN_PATH, emailAddress, password);

        if (sent.response.status !== 200)
        {
            throw new Error(`Signing ${emailAddress} in was answered with ${sent.response.status}.`);
        }

        return client;
    }

    /** Signs in with the posted address and password, and answers with the user's id as text. */
    private static async signInWithPostedCredentials(context: RouteContext): Promise<HttpResponse>
    {
        const credentials = await context.request.json<{ email: string; password: string }>();
        const user = await context.auth.authenticate(credentials);

        return context.response.json({ id: String(TestUsersTable.rowOf(user).id) });
    }

    /** Makes the session's token, when it has none yet, as the shipped apps' token route does. The session middleware writes it on the answer. */
    private static makeCsrfToken(context: RouteContext): HttpResponse
    {
        context.session.csrfToken();

        return context.response.noContent();
    }

    private static async scanFixture(): Promise<ScannedFixtureTree>
    {
        AuthTestWiring.fixtureScan ??= ScannedFixtureTree.scan(AuthTestWiring.FIXTURE_ROOT);

        return await AuthTestWiring.fixtureScan;
    }
}
