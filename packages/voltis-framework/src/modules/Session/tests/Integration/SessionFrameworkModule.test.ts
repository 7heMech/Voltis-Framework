import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { EventsFrameworkModule } from "#voltis/modules/Events/EventsFrameworkModule";
import { CookieManager } from "#voltis/modules/Http/Cookies/CookieManager";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { MiddlewareGroupRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { HttpGroup } from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { QueueFrameworkModule } from "#voltis/modules/Queue/QueueFrameworkModule";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { SessionConfigInvalidError } from "#voltis/modules/Session/Errors/SessionConfigInvalidError";
import { SessionConfigMissingError } from "#voltis/modules/Session/Errors/SessionConfigMissingError";
import { PruneExpiredSessionsJob } from "#voltis/modules/Session/FrameworkJobs/PruneExpiredSessionsJob";
import { SessionLockMiddleware } from "#voltis/modules/Session/Middleware/SessionLockMiddleware";
import { SessionMiddleware } from "#voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "#voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { SessionFrameworkModule } from "#voltis/modules/Session/SessionFrameworkModule";
import { SessionLifecycle } from "#voltis/modules/Session/SessionLifecycle";
import { SessionManager } from "#voltis/modules/Session/SessionManager";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installTestConfigRepository } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { JobKernelHarness } from "#voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import type { SessionTestWiringOptions } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * The Session framework module's boot, the check it makes as the server
 * starts, and the framework's own prune of expired sessions. With
 * sessions on, the boot refuses every configuration that would store a
 * session nowhere or send its cookie unencrypted, so a mistake fails the
 * boot rather than the first request, and the server's start warns of
 * every route that keeps a session and can change something with no
 * CSRF check, which a page on another site could send with a visitor's
 * session. The prune is registered whenever the app has a queue, so a
 * run queued earlier always finds its class, and scheduled hourly, once,
 * only where a worker can run it.
 */

const SESSION_ON = { enabled: true, driver: "database", userIdType: "bigint", cookie: { name: "user_session" } } as const;

const SYNC_AND_DATABASE_QUEUES = {
    sync: { driver: "sync" },
    database: { driver: "database", connection: "primary" },
    reports: { driver: "database", connection: "archive" },
} as const;

/** What a boot is given: each part of the config tree, and which other modules the app has. */
type BootSetup = {
    readonly session?: Readonly<Record<string, unknown>> | undefined;
    readonly queue?: Readonly<Record<string, unknown>>;
    readonly http?: Readonly<Record<string, unknown>>;
    readonly database?: Readonly<Record<string, unknown>>;
    readonly withQueue?: boolean;
    readonly withCookieJar?: boolean;
    readonly withDatabase?: boolean;
};

let configRepository: ConfigRepository;

const fakeDatabases: FakeDatabase[] = [];

let restoreLogger: () => void = () => undefined;

/** Installs the config tree `setup` describes over working defaults, sessions on. */
function installConfig(setup: BootSetup): void
{
    configRepository.set("app", { environment: "local" });
    configRepository.set("database", setup.database ?? { default: "primary" });
    configRepository.set("http", setup.http ?? { cookies: { encrypt: true, except: [] } });
    configRepository.set("queue", setup.queue ?? { default: "database", connections: SYNC_AND_DATABASE_QUEUES });

    if (Object.hasOwn(setup, "session") === false || setup.session !== undefined)
    {
        configRepository.set("session", setup.session ?? SESSION_ON);
    }
}

/** Registers the modules an app with `setup` has, in their framework order, and boots the Session module. */
async function bootSession(setup: BootSetup = {}): Promise<ServiceContainer>
{
    installConfig(setup);

    const container = createTestServiceContainer();

    new EventsFrameworkModule().register(container);

    if (setup.withDatabase !== false)
    {
        const fakeDatabase = FakeDatabase.create({
            extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        });

        fakeDatabases.push(fakeDatabase);
        container.registerFrameworkSingleton(DatabaseManager as unknown as ServiceConstructor<DatabaseManager>, fakeDatabase.manager, "DatabaseManager");
    }

    if (setup.withCookieJar !== false)
    {
        container.registerFrameworkSingleton(
            CookieManager as unknown as ServiceConstructor<CookieManager>,
            CookieManager.fromConfig(undefined, false),
            "CookieManager"
        );
    }

    const sessionModule = new SessionFrameworkModule();

    sessionModule.register(container);

    if (setup.withQueue !== false)
    {
        new QueueFrameworkModule().register(container);
    }

    await sessionModule.boot(container);

    return container;
}

/**
 * The connection, job, zone and declaring module of each entry the boot
 * scheduled for the session prune, once schedule registration closes. The
 * Queue module's own prune of finished jobs is scheduled beside it, and
 * left out.
 */
async function scheduledPrunes(container: ServiceContainer): Promise<readonly (readonly unknown[])[]>
{
    const queueManager = await container.resolve(QueueManager);

    queueManager.openScheduleRegistration().close();

    return ["sync", "database", "reports"].flatMap((connectionName) => queueManager.scheduleEntriesFor(connectionName)
        .filter((entry) => entry.work.classKey === "voltis#PruneExpiredSessionsJob")
        .map((entry) => [
        entry.work.options.connection,
        entry.work.classKey,
        entry.occurrences.timeZone,
        entry.declaredBy,
    ]));
}

/** The refusal booting with `setup` meets. */
async function bootRefusal(setup: BootSetup): Promise<SessionConfigInvalidError>
{
    return await FailureCapture.rejection(async () => await bootSession(setup), SessionConfigInvalidError);
}

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
    configRepository = installTestConfigRepository();
});

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }

    resetFrameworkGlobals();
    restoreLogger();
});

describe("SessionFrameworkModule — register()", () =>
{
    test("registers the manager, the lifecycle and both middleware, each under its own type name", async () =>
    {
        const container = await bootSession();
        const lifecycle = await container.resolve(SessionLifecycle);

        expect(await container.resolve(SessionManager)).toBeInstanceOf(SessionManager);
        expect(lifecycle).toBeInstanceOf(SessionLifecycle);
        expect(await container.resolve(SessionMiddleware)).toBeInstanceOf(SessionMiddleware);
        expect(await container.resolve(SessionLockMiddleware)).toBeInstanceOf(SessionLockMiddleware);

        for (const typeName of ["SessionManager", "SessionLifecycle", "SessionMiddleware", "SessionLockMiddleware"])
        {
            expect([typeName, await container.resolve(typeName)]).toEqual([typeName, expect.anything()]);
        }
    });

    test("a tree missing a required key fails the boot naming that key, before anything is registered", () =>
    {
        for (const [sessionTree, missingKey] of [
            [undefined, "session.driver"],
            [{ enabled: true, cookie: { name: "user_session" } }, "session.driver"],
            [{ enabled: true, driver: "database" }, "session.cookie.name"],
        ] as const)
        {
            installConfig({ session: sessionTree });

            const container = createTestServiceContainer();
            const refusal = FailureCapture.thrown(() => new SessionFrameworkModule().register(container), SessionConfigMissingError);

            expect([missingKey, refusal.missingKey]).toEqual([missingKey, missingKey]);
            expect(container.has(SessionManager)).toBe(false);
            configRepository = installTestConfigRepository();
        }
    });

    test("a setting outside its domain fails the boot through the validator", () =>
    {
        installConfig({ session: { ...SESSION_ON, cookie: { name: "user_session", sameSite: "none" } } });

        const refusal = FailureCapture.thrown(() => new SessionFrameworkModule().register(createTestServiceContainer()), SessionConfigInvalidError);

        expect(refusal.configKeyPath).toBe("session.cookie.sameSite");
    });
});

describe("SessionFrameworkModule — boot() refuses what would store a session nowhere or send its cookie unencrypted", () =>
{
    test("http.cookies.encrypt off is refused, naming that setting", async () =>
    {
        const refusal = await bootRefusal({ http: { cookies: { encrypt: false } } });

        expect(refusal.configKeyPath).toBe("http.cookies.encrypt");
        expect(refusal.message).toContain("would send the session's cookie unencrypted");
    });

    test("the session cookie's name in http.cookies.except is refused, naming it", async () =>
    {
        const refusal = await bootRefusal({ http: { cookies: { encrypt: true, except: ["theme", "user_session"] } } });

        expect(refusal.configKeyPath).toBe("http.cookies.except");
        expect(refusal.message).toContain("lists 'user_session'");
    });

    test("an app with no cookie jar is refused, naming the HTTP module", async () =>
    {
        const refusal = await bootRefusal({ withCookieJar: false });

        expect(refusal.configKeyPath).toBe("session.enabled");
        expect(refusal.message).toContain("no cookie jar to encrypt the session's cookie");
    });

    test("a session.connection config/database.ts does not declare is refused, listing the ones it does", async () =>
    {
        const refusal = await bootRefusal({ session: { ...SESSION_ON, connection: "reporting" } });

        expect(refusal.configKeyPath).toBe("session.connection");
        expect(refusal.message).toContain("names 'reporting', which config/database.ts does not declare. It declares: primary, archive.");
    });

    test("a database.default config/database.ts does not declare is refused, naming database.default", async () =>
    {
        const refusal = await bootRefusal({ database: { default: "missing" } });

        expect(refusal.configKeyPath).toBe("database.default");
    });

    test("no connection named anywhere is refused, telling the app to name one or turn sessions off", async () =>
    {
        const refusal = await bootRefusal({ database: { default: null } });

        expect(refusal.configKeyPath).toBe("session.enabled");
        expect(refusal.message).toContain("names no default connection");
    });

    test("an app with no Database module declares no connection, so it is refused too", async () =>
    {
        const refusal = await bootRefusal({ withDatabase: false });

        expect(refusal.message).toContain("It declares: (none).");
    });

    test("with sessions off, none of those is checked: an app with no database or cookie jar boots", async () =>
    {
        const container = await bootSession({
            session: { ...SESSION_ON, enabled: false },
            http: { cookies: { encrypt: false } },
            withDatabase: false,
            withCookieJar: false,
        });

        expect(container.has(SessionManager)).toBe(true);
    });
});

describe("SessionFrameworkModule — boot() registers and schedules the prune", () =>
{
    test("with a database default queue connection, the prune is registered and scheduled hourly in UTC, once, on that connection", async () =>
    {
        const container = await bootSession();

        expect(container.has(PruneExpiredSessionsJob)).toBe(true);
        expect(await scheduledPrunes(container)).toEqual([["database", "voltis#PruneExpiredSessionsJob", "UTC", "The Session framework module"]]);
    });

    test("session.prune.queueConnection names the connection it is scheduled on, in place of the default", async () =>
    {
        const container = await bootSession({ session: { ...SESSION_ON, prune: { queueConnection: "reports" } } });

        expect((await scheduledPrunes(container)).map(([connectionName]) => connectionName)).toEqual(["reports"]);
    });

    test("on a sync connection, where no worker could run a schedule, it is registered and not scheduled", async () =>
    {
        const container = await bootSession({ queue: { default: "sync", connections: SYNC_AND_DATABASE_QUEUES } });

        expect(container.has(PruneExpiredSessionsJob)).toBe(true);
        expect(await scheduledPrunes(container)).toEqual([]);
    });

    test("a prune connection config/queue.ts does not declare fails the boot, listing the ones it does", async () =>
    {
        const refusal = await bootRefusal({ session: { ...SESSION_ON, prune: { queueConnection: "nightly" } } });

        expect(refusal.configKeyPath).toBe("session.prune.queueConnection");
        expect(refusal.message).toContain("names 'nightly', which config/queue.ts does not declare. It declares: sync, database, reports.");
    });

    test("with sessions off it is registered, so a run queued before they were turned off still finds its class, and not scheduled", async () =>
    {
        const container = await bootSession({ session: { ...SESSION_ON, enabled: false } });

        expect(container.has(PruneExpiredSessionsJob)).toBe(true);
        expect(await scheduledPrunes(container)).toEqual([]);
    });

    test("an app with no Queue module registers nothing for it", async () =>
    {
        const container = await bootSession({ withQueue: false });

        expect(container.has(PruneExpiredSessionsJob)).toBe(false);
        expect(container.has(FrameworkJobRegistry)).toBe(false);
    });
});

describe("SessionFrameworkModule — the warning as the server starts, of a route that keeps a session with no CSRF check", () =>
{
    let warningCapture: ReturnType<typeof installCapturingLogger>;
    let warningTransport: CapturingTransport;

    beforeEach(() =>
    {
        warningCapture = installCapturingLogger();
        warningTransport = warningCapture.transport;
    });

    afterEach(() =>
    {
        warningCapture.restore();
    });

    /** What every route below answers; the check reads the routes' stacks, never their answers. */
    const answerNothing: RouteHandler = (context) => context.response.empty();

    /**
     * Runs the check the server runs as it starts, over the routes
     * `registerRoutes` registers: the router compiled with the web group
     * as an app's kernel declares it, the session and the CSRF check, and
     * the global middleware `registerGlobal` adds. Answers the routes the
     * warning names, or `null` when nothing was said.
     */
    async function routesNamedAsTheServerStarts(
        container: ServiceContainer,
        registerRoutes: (router: Router) => void,
        registerGlobal: (middlewareGlobalRegistry: MiddlewareGlobalRegistry) => void = () => undefined
    ): Promise<readonly string[] | null>
    {
        const router = new Router();
        const groupRegistry = new MiddlewareGroupRegistry();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

        groupRegistry.register(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware], "the app's HTTP kernel");
        registerRoutes(router);
        registerGlobal(middlewareGlobalRegistry);
        router.compile(container, groupRegistry);

        (await container.resolve(SessionLifecycle)).checkBeforeServing(router.servedRoutes(middlewareGlobalRegistry));

        const warnings = (await recordsCapturedOnChannel(warningTransport, "Session")).filter((record) => record.level === LogLevel.WARN);

        expect(warnings.length).toBeLessThanOrEqual(1);

        return warnings[0] === undefined ? null : warnings[0].context["routes"] as readonly string[];
    }

    test.each(["POST", "PUT", "PATCH", "DELETE"] as const)("a %s route with the session middleware and no CSRF check is named, with what to add", async (method) =>
    {
        const container = await bootSession();
        const named = await routesNamedAsTheServerStarts(container, (router) =>
        {
            const register = { POST: router.post, PUT: router.put, PATCH: router.patch, DELETE: router.delete }[method].bind(router);

            register("/bare/session-only", answerNothing).middleware(SessionMiddleware);
        });
        const warning = (await recordsCapturedOnChannel(warningTransport, "Session")).find((record) => record.level === LogLevel.WARN);

        expect(named).toEqual([`${method} /bare/session-only`]);
        expect(warning?.message).toContain("Add VerifyCsrfTokenMiddleware after SessionMiddleware, as the web group has it");
    });

    test.each(["GET", "HEAD", "OPTIONS"] as const)("a %s route with the session middleware and no CSRF check is not named: the check never runs on it", async (method) =>
    {
        const container = await bootSession();
        const named = await routesNamedAsTheServerStarts(container, (router) =>
        {
            const register = { GET: router.get, HEAD: router.head, OPTIONS: router.options }[method].bind(router);

            register("/bare/page", answerNothing).middleware(SessionMiddleware);
        });

        expect(named).toBeNull();
    });

    test("a route in the web group, which runs both, is not named", async () =>
    {
        const container = await bootSession();
        const named = await routesNamedAsTheServerStarts(container, (router) =>
        {
            router.group({ middleware: [HttpGroup.Web] }, (webGroup) =>
            {
                webGroup.post("/profile", answerNothing);
            });
        });

        expect(named).toBeNull();
    });

    test("a web-group route whose stack lost the session middleware through withoutMiddleware() keeps no session, and is not named", async () =>
    {
        const container = await bootSession();
        const named = await routesNamedAsTheServerStarts(container, (router) =>
        {
            router.group({ middleware: [HttpGroup.Web] }, (webGroup) =>
            {
                webGroup.post("/webhook", answerNothing).withoutMiddleware(SessionMiddleware);
            });
        });

        expect(named).toBeNull();
    });

    test("a web-group route whose stack lost only the CSRF check through withoutMiddleware() keeps its session, and is named", async () =>
    {
        const container = await bootSession();
        const named = await routesNamedAsTheServerStarts(container, (router) =>
        {
            router.group({ middleware: [HttpGroup.Web] }, (webGroup) =>
            {
                webGroup.post("/profile", answerNothing);
                webGroup.post("/unprotected", answerNothing).withoutMiddleware(VerifyCsrfTokenMiddleware);
            });
        });

        expect(named).toEqual(["POST /unprotected"]);
    });

    test("the session middleware run globally counts as the route's own: a route that adds no CSRF check is named", async () =>
    {
        const container = await bootSession();
        const named = await routesNamedAsTheServerStarts(
            container,
            (router) =>
            {
                router.post("/global-session", answerNothing);
                router.post("/global-session-checked", answerNothing).middleware(VerifyCsrfTokenMiddleware);
            },
            (middlewareGlobalRegistry) => middlewareGlobalRegistry.registerBeforeMiddleware(SessionMiddleware)
        );

        expect(named).toEqual(["POST /global-session"]);
    });

    test("every unprotected route is named in the one warning, and a route that keeps no session is not", async () =>
    {
        const container = await bootSession();
        const named = await routesNamedAsTheServerStarts(container, (router) =>
        {
            router.post("/first", answerNothing).middleware(SessionMiddleware);
            router.post("/no-session", answerNothing);
            router.delete("/second/:id", answerNothing).middleware(SessionMiddleware);
        });

        expect(named).toEqual(["POST /first", "DELETE /second/:id"]);
    });

    test("with sessions off there is no session to protect, and nothing is said", async () =>
    {
        const container = await bootSession({ session: { ...SESSION_ON, enabled: false } });
        const named = await routesNamedAsTheServerStarts(container, (router) =>
        {
            router.post("/bare/session-only", answerNothing).middleware(SessionMiddleware);
        });

        expect(named).toBeNull();
    });
});

describe("PruneExpiredSessionsJob", () =>
{
    SessionTestWiring.installIsolation();

    /** Runs one attempt at the prune through the job kernel, over a wiring's manager. */
    async function runPrune(wiringOptions: SessionTestWiringOptions, abortOnceStarted: AbortController | null = null): Promise<{
        readonly wiring: SessionTestWiring;
        readonly outcome: string;
    }>
    {
        const wiring = SessionTestWiring.create(wiringOptions);
        const container = createTestServiceContainer();
        const frameworkJobs = new FrameworkJobRegistry();

        container.registerFrameworkTransientFactory(
            PruneExpiredSessionsJob as unknown as ServiceConstructor<PruneExpiredSessionsJob>,
            () => new PruneExpiredSessionsJob(wiring.manager),
            "PruneExpiredSessionsJob"
        );
        frameworkJobs.register(container, PruneExpiredSessionsJob, "PruneExpiredSessionsJob");

        for (let index = 0; index < 5; index += 1)
        {
            await wiring.withSession({ expiresAt: Clock.now() });
        }

        await wiring.withSession({ userId: 42 });

        if (abortOnceStarted !== null)
        {
            const deleteExpired = wiring.driver.deleteExpired.bind(wiring.driver);

            // The attempt is told to stop once its prune has started, as a
            // worker told to stop mid-run tells it.
            wiring.driver.deleteExpired = async (...pruneArguments: Parameters<typeof deleteExpired>) =>
            {
                abortOnceStarted.abort();

                return await deleteExpired(...pruneArguments);
            };
        }

        const result = await JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs }).runAttempt(
            JobKernelHarness.attemptAt("voltis#PruneExpiredSessionsJob", {
                kind: "framework",
                queue: "voltis",
                abortSignal: abortOnceStarted === null ? null : abortOnceStarted.signal,
            })
        );

        return { wiring: wiring, outcome: result.outcome };
    }

    test("one attempt through the job kernel deletes every expired session and keeps the live one", async () =>
    {
        const { wiring, outcome } = await runPrune({});

        expect(outcome).toBe("finished");
        expect(wiring.driver.storedRecords().map((record) => record.userId)).toEqual([42]);
    });

    test("with sessions turned off since it was queued, it finishes without asking the store", async () =>
    {
        const { wiring, outcome } = await runPrune({ session: { enabled: false } });

        expect(outcome).toBe("finished");
        expect(wiring.driver.callsOf("deleteExpired")).toBe(0);
        expect(wiring.driver.storedRecords()).toHaveLength(6);
    });

    test("an attempt told to stop once its prune has started deletes the chunk in hand and stops, leaving the rest for the next run", async () =>
    {
        const { wiring } = await runPrune({ pruneChunkSize: 2 }, new AbortController());

        expect(wiring.driver.callsOf("deleteExpired")).toBe(1);
        expect(wiring.driver.storedRecords()).toHaveLength(4);
    });

    test("it is the framework's own job: one attempt, a ten-minute timeout, and a name that survives minification", () =>
    {
        expect([PruneExpiredSessionsJob.maxAttempts, PruneExpiredSessionsJob.timeout.toMilliseconds(), PruneExpiredSessionsJob.displayName])
            .toEqual([1, 600_000, "PruneExpiredSessionsJob"]);
    });
});
