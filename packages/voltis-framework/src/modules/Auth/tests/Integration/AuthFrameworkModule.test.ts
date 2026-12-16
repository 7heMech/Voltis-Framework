import { afterEach, describe, expect, test } from "bun:test";

import { Auth } from "#voltis/modules/Auth/Auth";
import { AuthFrameworkModule } from "#voltis/modules/Auth/AuthFrameworkModule";
import { AuthManager } from "#voltis/modules/Auth/AuthManager";
import { AuthConfigInvalidError } from "#voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthConfigMissingError } from "#voltis/modules/Auth/Errors/AuthConfigMissingError";
import { AuthFrameworkModuleMissingError } from "#voltis/modules/Auth/Errors/AuthFrameworkModuleMissingError";
import { PruneAuthTokensJob } from "#voltis/modules/Auth/FrameworkJobs/PruneAuthTokensJob";
import { SendAuthMailJob } from "#voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { AuthenticatedStreamRegistry } from "#voltis/modules/Auth/Internal/AuthenticatedStreamRegistry";
import { hasGlobalAuthManager } from "#voltis/modules/Auth/Internal/GlobalAuthManagerAccessor";
import { hasGlobalEmailVerifier } from "#voltis/modules/Auth/Internal/GlobalEmailVerifierAccessor";
import { hasGlobalMagicLinkManager } from "#voltis/modules/Auth/Internal/GlobalMagicLinkManagerAccessor";
import { hasGlobalPasswordManager } from "#voltis/modules/Auth/Internal/GlobalPasswordManagerAccessor";
import { Passwords } from "#voltis/modules/Auth/Passwords";
import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthModuleBoot, AuthModuleQueue } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import type { AuthModuleBootOptions } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { installTestConfigRepository } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * The Auth framework module through an application's life. `register()`
 * fails the boot on a missing or wrong `config/auth.ts`, publishes the
 * four facades' slots and registers the services behind them, and
 * reaches neither the database, the queue nor the session store, so an
 * application without one of those modules still boots. `boot()` checks
 * each queue connection `config/auth.ts` names against `config/queue.ts`,
 * registers both of the module's jobs whatever the config says, so a job
 * queued under an earlier setting still finds its class, and schedules
 * the hourly prune only where a worker can run it, whether or not the
 * app goes on to call `Auth.configure()`. `shutdown()` stops the recheck
 * of open streams.
 */

const SYNC_AND_DATABASE_QUEUES = {
    sync: { driver: "sync" },
    database: { driver: "database", connection: "primary" },
    reports: {
        driver: "database",
        connection: "primary",
        tables: { jobs: "report_jobs", failed: "report_failed_jobs", finished: "report_finished_jobs", schedules: "report_schedules" },
    },
} as const;

/** Every fake database a case bound by hand, released after it. */
const boundDatabases: FakeOrmDatabase[] = [];

/** Releases every fake database a case bound by hand, while the logger their shutdown writes to is bound. */
async function releaseBoundDatabases(): Promise<void>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
}

// Registered before the wiring's isolation, which resets the logger.
afterEach(releaseBoundDatabases);

AuthTestWiring.installIsolation();

/**
 * Installs the config trees and a capturing logger, and runs the
 * modules' `register()` over a plain container with no Database module
 * on it, for a case about what `register()` builds or refuses.
 */
async function registerOnPlainContainer(options: Omit<AuthModuleBootOptions, "container" | "databaseManager">): Promise<ServiceContainer>
{
    const configRepository = installTestConfigRepository();
    const database = FakeOrmDatabase.bind();
    const container = createTestServiceContainer();

    installCapturingLogger();
    boundDatabases.push(database);

    await AuthModuleBoot.register(configRepository, { sessions: null, ...options, container: container, databaseManager: database.manager });

    return container;
}

/**
 * The connection, job, zone and declaring module of each entry the boot
 * scheduled for the prune of auth's links and codes, once schedule
 * registration closes, on each connection the case's config declares.
 */
async function scheduledAuthPrunes(container: ServiceContainer): Promise<readonly (readonly unknown[])[]>
{
    const queueManager = await container.resolve(QueueManager);

    queueManager.openScheduleRegistration().close();

    return Object.keys(SYNC_AND_DATABASE_QUEUES).flatMap((connectionName) => queueManager.scheduleEntriesFor(connectionName)
        .filter((entry) => entry.work.classKey === "voltis#PruneAuthTokensJob")
        .map((entry) => [entry.work.options.connection, entry.work.classKey, entry.occurrences.timeZone, entry.declaredBy]));
}

/** A wiring with the real Queue module, over `queue` as config/queue.ts. */
async function wiringWithQueueModule(queue: Readonly<Record<string, unknown>>, auth?: Readonly<Record<string, unknown>>): Promise<AuthTestWiring>
{
    return await AuthTestWiring.create({
        queueModule: AuthModuleQueue.Module,
        queue: queue,
        ...(auth === undefined ? {} : { auth: auth }),
    });
}

describe("AuthFrameworkModule — register() and config/auth.ts", () =>
{
    test.each([
        ["an empty auth tree", {}],
        ["an auth tree with every block but the pages", { passwords: {}, mail: { queued: false } }],
    ])("%s fails the boot with AuthConfigMissingError naming auth.pages, and nothing is published", async (_label, authTree) =>
    {
        const refusal = await FailureCapture.rejection(async () => await registerOnPlainContainer({ auth: authTree }), AuthConfigMissingError);

        expect(refusal.missingKey).toBe("auth.pages");
        expect(refusal.message).toEndWith(StarterConfigFile.whereToFind("auth.ts"));
        expect(hasGlobalAuthManager()).toBe(false);
    });

    test("a setting outside its domain fails the boot at register(), through the validator, naming the setting", async () =>
    {
        const refusal = await FailureCapture.rejection(
            async () => await registerOnPlainContainer({ auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, pages: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG["pages"] as object, home: "//elsewhere.example" } } }),
            AuthConfigInvalidError
        );

        expect(refusal.configKeyPath).toBe("auth.pages.home");
        expect(hasGlobalPasswordManager()).toBe(false);
    });

    test("register() publishes all four facades' slots, each holding the object the container hands out", async () =>
    {
        const container = await registerOnPlainContainer({});

        expect([hasGlobalAuthManager(), hasGlobalPasswordManager(), hasGlobalEmailVerifier(), hasGlobalMagicLinkManager()]).toEqual([true, true, true, true]);
        expect(Auth.current()).toBe(await container.resolve(AuthManager as unknown as ServiceConstructor<AuthManager>));
    });

    test("resetting the framework's globals empties all four slots, so no booted manager leaks into the next test", async () =>
    {
        await registerOnPlainContainer({});
        await releaseBoundDatabases();

        resetFrameworkGlobals();

        expect([hasGlobalAuthManager(), hasGlobalPasswordManager(), hasGlobalEmailVerifier(), hasGlobalMagicLinkManager()]).toEqual([false, false, false, false]);
    });
});

describe("AuthFrameworkModule — an application without one of the modules it reaches", () =>
{
    test("with no Database module it registers and boots, and the first call that reads a user names the module", async () =>
    {
        const container = await registerOnPlainContainer({ queueModule: AuthModuleQueue.None });

        await new AuthFrameworkModule().boot(container);
        Auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint) });

        const refusal = await FailureCapture.rejection(async () => await Auth.findUser(1), AuthFrameworkModuleMissingError);

        expect(refusal.moduleName).toBe("Database");
    });

    test("with no Mail module it registers and boots, and the first call that sends an auth email names the module", async () =>
    {
        const wiring = await AuthTestWiring.create({ withMail: false, heldUsers: [TestUsersTable.heldRow()] });
        const refusal = await FailureCapture.rejection(async () => await Passwords.sendFirstPasswordLink(1), AuthFrameworkModuleMissingError);

        expect(refusal.moduleName).toBe("Mail");
        expect(wiring.auth).toBe(Auth.current());
    });

    test("with no Http module it registers and boots: the URL generator is reached only when a link is built", async () =>
    {
        const container = await registerOnPlainContainer({ queueModule: AuthModuleQueue.None });

        await new AuthFrameworkModule().boot(container);

        expect(container.has(AuthManager as unknown as ServiceConstructor<AuthManager>)).toBe(true);
    });

    test("with no Session module it registers and boots, listening to no session save", async () =>
    {
        const wiring = await AuthTestWiring.create({ sessions: null });

        expect(wiring.sessions).toBeNull();
        expect(Auth.current()).toBe(wiring.auth);
    });
});

describe("AuthFrameworkModule — boot() checks the queue connections config/auth.ts names", () =>
{
    test.each([
        ["auth.mail.connection", { mail: { queued: true, connection: "auth-mail" } }],
        ["auth.prune.queueConnection", { prune: { queueConnection: "auth-prune" } }],
    ])("%s naming a connection config/queue.ts does not declare fails the boot, listing the ones it does", async (configKeyPath, authSettings) =>
    {
        const refusal = await FailureCapture.rejection(
            async () => await AuthTestWiring.create({
                auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, ...authSettings },
                queue: { default: "sync", connections: SYNC_AND_DATABASE_QUEUES },
            }),
            AuthConfigInvalidError
        );

        expect(refusal.configKeyPath).toBe(configKeyPath);
        expect(refusal.message).toContain("names a queue connection that config/queue.ts does not declare. It declares: sync, database, reports.");
    });

    test("a connection config/queue.ts declares is accepted for both settings", async () =>
    {
        const wiring = await AuthTestWiring.create({
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true, connection: "sync" }, prune: { queueConnection: "sync" } },
            queue: { default: "sync", connections: SYNC_AND_DATABASE_QUEUES },
        });

        expect(Auth.current()).toBe(wiring.auth);
    });

    test("an inherited property of the declared connections is not taken for a connection", async () =>
    {
        const refusal = await FailureCapture.rejection(
            async () => await AuthTestWiring.create({
                auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true, connection: "toString" } },
                queue: { default: "sync", connections: SYNC_AND_DATABASE_QUEUES },
            }),
            AuthConfigInvalidError
        );

        expect(refusal.configKeyPath).toBe("auth.mail.connection");
    });

    test("an app with no queue connections names none, so nothing is checked and the boot goes on", async () =>
    {
        const container = await registerOnPlainContainer({
            queueModule: AuthModuleQueue.None,
            queue: {},
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: false, connection: "anything" } },
        });

        await new AuthFrameworkModule().boot(container);

        expect(hasGlobalAuthManager()).toBe(true);
    });
});

describe("AuthFrameworkModule — boot() registers the module's two jobs", () =>
{
    test("both jobs are registered with auth mail sent inside the call, so a job queued under an earlier setting still finds its class", async () =>
    {
        const wiring = await AuthTestWiring.create({ auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: false } } });
        const frameworkJobs = await wiring.container.resolve(FrameworkJobRegistry);

        expect([frameworkJobs.keyOf(SendAuthMailJob), frameworkJobs.keyOf(PruneAuthTokensJob)]).toEqual(["voltis#SendAuthMailJob", "voltis#PruneAuthTokensJob"]);
    });

    test("the prune gets one attempt and ten minutes, since the next run deletes what a failed one left, and the send job runs once", () =>
    {
        expect([PruneAuthTokensJob.displayName, PruneAuthTokensJob.maxAttempts, PruneAuthTokensJob.timeout.toMilliseconds()])
            .toEqual(["PruneAuthTokensJob", 1, 10 * 60 * 1000]);
        expect([SendAuthMailJob.displayName, SendAuthMailJob.runOnce]).toEqual(["SendAuthMailJob", true]);
    });

    test("an app with no Queue module registers neither, and boots", async () =>
    {
        const wiring = await AuthTestWiring.create({ queueModule: AuthModuleQueue.None });

        expect(wiring.container.has(FrameworkJobRegistry)).toBe(false);
        expect(Auth.current()).toBe(wiring.auth);
    });
});

describe("AuthFrameworkModule — boot() schedules the hourly prune", () =>
{
    test("on a database default connection it is scheduled once, hourly in UTC, by the Auth module", async () =>
    {
        const wiring = await wiringWithQueueModule({ default: "database", connections: SYNC_AND_DATABASE_QUEUES });

        expect(await scheduledAuthPrunes(wiring.container)).toEqual([["database", "voltis#PruneAuthTokensJob", "UTC", "The Auth framework module"]]);
    });

    test("auth.prune.queueConnection names the connection it is scheduled on, in place of the default", async () =>
    {
        const wiring = await wiringWithQueueModule(
            { default: "sync", connections: SYNC_AND_DATABASE_QUEUES },
            { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, prune: { queueConnection: "reports" } }
        );

        expect(await scheduledAuthPrunes(wiring.container)).toEqual([["reports", "voltis#PruneAuthTokensJob", "UTC", "The Auth framework module"]]);
    });

    test("on a sync connection it is not scheduled, since no worker runs a schedule there", async () =>
    {
        const wiring = await wiringWithQueueModule({ default: "sync", connections: SYNC_AND_DATABASE_QUEUES });

        expect(await scheduledAuthPrunes(wiring.container)).toEqual([]);
    });

    test("in an app that never calls Auth.configure() it is scheduled all the same, since the schedule is fixed before the app's code runs", async () =>
    {
        const wiring = await AuthTestWiring.create({
            configuresAuth: false,
            queueModule: AuthModuleQueue.Module,
            queue: { default: "database", connections: SYNC_AND_DATABASE_QUEUES },
        });

        expect(await scheduledAuthPrunes(wiring.container)).toHaveLength(1);
    });

    test("in such an app the prune job runs and does nothing: no statement, and no warning", async () =>
    {
        const wiring = await AuthTestWiring.create({ configuresAuth: false });
        const pruneJob = await wiring.container.resolve(PruneAuthTokensJob as unknown as ServiceConstructor<PruneAuthTokensJob>);

        await pruneJob.handle();

        expect(wiring.database.statements()).toEqual([]);
        expect(await warningsCapturedBy(wiring.log)).toEqual([]);
    });
});

describe("AuthFrameworkModule — boot() and the recheck of open streams", () =>
{
    const RECHECK_OFF_WARNING = "auth.streams.recheckInterval is null, so the open streams of signed-in users are never rechecked.";

    test("in production with the recheck turned off, the boot warns once that such a stream stays open", async () =>
    {
        const wiring = await AuthTestWiring.create({
            app: { environment: "production", url: "https://app.test" },
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, streams: { recheckInterval: null } },
        });

        expect((await warningsCapturedBy(wiring.log)).filter((warning) => warning.message.startsWith(RECHECK_OFF_WARNING))).toHaveLength(1);
    });

    test.each([
        ["outside production with the recheck off", { environment: "local", url: "http://app.test" }, null],
        ["in production with the recheck on", { environment: "production", url: "https://app.test" }, undefined],
    ])("%s, nothing is warned of", async (_label, app, recheckInterval) =>
    {
        const wiring = await AuthTestWiring.create({
            app: app,
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, ...(recheckInterval === undefined ? {} : { streams: { recheckInterval: recheckInterval } }) },
        });

        expect((await warningsCapturedBy(wiring.log)).filter((warning) => warning.message.startsWith(RECHECK_OFF_WARNING))).toEqual([]);
    });
});

describe("AuthFrameworkModule — shutdown()", () =>
{
    test("forgets the open streams and stops their recheck, through the container the hook is given", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const openStreams = await wiring.container.resolve(AuthenticatedStreamRegistry as unknown as ServiceConstructor<AuthenticatedStreamRegistry>);

        await wiring.authModule.shutdown(wiring.container);

        expect(openStreams.openStreamCount).toBe(0);
    });

    test("on a container the module never registered on, it does nothing and throws nothing", async () =>
    {
        installTestConfigRepository();

        expect(await new AuthFrameworkModule().shutdown(createTestServiceContainer())).toBeUndefined();
    });
});
