import { afterEach, describe, expect, test } from "bun:test";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { PruneAuthTokensJob } from "#voltis/modules/Auth/FrameworkJobs/PruneAuthTokensJob";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { FrameworkJobQueue } from "#voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { SessionManager } from "#voltis/modules/Session/SessionManager";
import { AuthModuleBoot, AuthModuleQueue } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { installTestConfigRepository } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * Runs the real Auth module beside its neighbours, in a kernel's order,
 * for the suites that need the module booted in an application shaped
 * a particular way: with or without sessions, mail and a queue. Each
 * shape is pinned by what the module then finds on the container, and
 * the real queue by a job it runs.
 */

const databases: FakeOrmDatabase[] = [];

afterEach(async () =>
{
    for (const database of databases.splice(0))
    {
        await database.release();
    }

    resetFrameworkGlobals();
});

function containerWithDatabase(): { readonly container: ReturnType<typeof createTestServiceContainer>; readonly database: FakeOrmDatabase }
{
    const database = FakeOrmDatabase.bind();
    const container = createTestServiceContainer();

    databases.push(database);
    container.registerFrameworkSingleton(DatabaseManager as unknown as ServiceConstructor<DatabaseManager>, database.manager, "DatabaseManager");

    return { container: container, database: database };
}

describe("AuthModuleBoot", () =>
{
    test("by default the application has sessions, mail and a recording queue, and the module registered both of its jobs", async () =>
    {
        const { container, database } = containerWithDatabase();
        const booted = await AuthModuleBoot.boot(installTestConfigRepository(), { container: container, databaseManager: database.manager });

        expect(booted.sessions).not.toBeNull();
        expect(booted.mailDriver).not.toBeNull();
        expect(booted.jobs).not.toBeNull();
        expect(container.has(SessionManager as unknown as ServiceConstructor<SessionManager>)).toBe(true);
        const jobKeys = await container.resolve(FrameworkJobRegistry);

        expect([jobKeys.findByKey("voltis#SendAuthMailJob"), jobKeys.findByKey("voltis#PruneAuthTokensJob")]).not.toContain(null);
    });

    test("with no Session module, the session tree says sessions are off and nothing of the session's is on the container", async () =>
    {
        const { container, database } = containerWithDatabase();
        const configRepository = installTestConfigRepository();
        const booted = await AuthModuleBoot.boot(configRepository, { container: container, databaseManager: database.manager, sessions: null });

        expect(booted.sessions).toBeNull();
        expect(configRepository.get<boolean>("session.enabled")).toBe(false);
        expect(container.has(SessionManager as unknown as ServiceConstructor<SessionManager>)).toBe(false);
    });

    test("with sessions turned off in config, the Session module's services are still on the container and session.enabled is false", async () =>
    {
        const { container, database } = containerWithDatabase();
        const configRepository = installTestConfigRepository();
        const booted = await AuthModuleBoot.boot(configRepository, { container: container, databaseManager: database.manager, sessionsEnabled: false });

        expect(booted.sessions).not.toBeNull();
        expect(configRepository.get<boolean>("session.enabled")).toBe(false);
        expect(container.has(SessionManager as unknown as ServiceConstructor<SessionManager>)).toBe(true);
    });

    test("with no Mail module and no queue, there is no mail driver and no recording queue to read", async () =>
    {
        const { container, database } = containerWithDatabase();
        const booted = await AuthModuleBoot.boot(installTestConfigRepository(), {
            container: container,
            databaseManager: database.manager,
            withMail: false,
            queueModule: AuthModuleQueue.None,
        });

        expect(booted.mailDriver).toBeNull();
        expect(booted.jobs).toBeNull();
    });

    test("with the real Queue module, booting connects its job runtime, so a job queued on the sync connection runs inside the call that queues it", async () =>
    {
        const { container, database } = containerWithDatabase();
        const booted = await AuthModuleBoot.boot(installTestConfigRepository(), {
            container: container,
            databaseManager: database.manager,
            queueModule: AuthModuleQueue.Module,
        });

        booted.auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint), mail: {} });
        await (await container.resolve(FrameworkJobQueue)).push(PruneAuthTokensJob);

        expect(database.statementsContaining("delete from").length).toBeGreaterThan(0);
    });

    test("with the recording queue, booting connects no job runtime, and a job queued is recorded and never run", async () =>
    {
        const { container, database } = containerWithDatabase();
        const booted = await AuthModuleBoot.boot(installTestConfigRepository(), { container: container, databaseManager: database.manager });

        booted.auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint), mail: {} });
        await (await container.resolve(FrameworkJobQueue)).push(PruneAuthTokensJob);

        expect(booted.jobs?.pushes.map((push) => push.jobName)).toEqual(["PruneAuthTokensJob"]);
        expect(database.statementsContaining("delete from")).toEqual([]);
    });

    test("with the real Queue module on a database connection, booting schedules the hourly prune", async () =>
    {
        const { container, database } = containerWithDatabase();

        await AuthModuleBoot.boot(installTestConfigRepository(), {
            container: container,
            databaseManager: database.manager,
            queueModule: AuthModuleQueue.Module,
            queue: { default: "database", connections: { database: { driver: "database", connection: "primary" } } },
        });

        const queueManager = await container.resolve(QueueManager);

        queueManager.openScheduleRegistration().close();

        // The Queue module schedules jobs of its own on the same connection.
        const scheduled = queueManager.scheduleEntriesFor("database")
            .filter((entry) => entry.declaredBy === "The Auth framework module")
            .map((entry) => [entry.work.classKey, entry.occurrences.timeZone, entry.declaredBy]);

        expect(scheduled).toEqual([["voltis#PruneAuthTokensJob", "UTC", "The Auth framework module"]]);
    });
});
