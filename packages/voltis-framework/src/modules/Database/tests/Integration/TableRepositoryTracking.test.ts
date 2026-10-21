import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { resetGlobalDatabaseManager, setGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { resetGlobalUnitOfWorkEngine, setGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How a table repository's reads are tracked by the request's unit of
 * work: a row this request already holds is answered from the identity
 * map without a query, and a loaded row's snapshot shares nothing with
 * the row, so an edit made inside one of its cells is seen.
 */

const DATABASE_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: {
            driver: "postgres",
            host: "primary.internal",
            database: "app_db",
            username: "app_user",
        },
    },
};

const documents = table("documents", {
    id: serial().primaryKey(),
    title: text(),
    meta: jsonb<{ labels: string[] }>(),
});

class DocumentRepository extends TableRepository<typeof documents>
{
    protected readonly table = documents;
}

type TrackingHarness = {
    readonly repository: DocumentRepository;
    readonly transport: CapturingTransport;
    selectsSent(): number;
    selectParameters(): readonly (readonly unknown[])[];
};

const openManagers: DatabaseManager[] = [];
const loggerRestorers: (() => void)[] = [];

function buildHarness(): TrackingHarness
{
    // The manager logs, at shutdown as at work, so every harness boots a
    // capturing logger first.
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const fakeConnections: FakeDriverConnection[] = [];

    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            // Fresh row objects on every execution, as a real server
            // sends: a cell edited after one read never leaks into the
            // next.
            fakeConnection.scriptComputedResultFor('from "documents"', () => ({
                rows: [{ c0: 1, c1: "Draft", c2: { labels: ["draft"] } }],
                affectedCount: 1,
                columnNames: ["c0", "c1", "c2"],
            }));
            fakeConnections.push(fakeConnection);
        },
    });

    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    const manager = new DatabaseManager(DATABASE_CONFIG, container, "test-app", driver, makePaginationSettings());

    openManagers.push(manager);
    setGlobalDatabaseManager(manager);
    setGlobalUnitOfWorkEngine(new UnitOfWorkEngine(UnitOfWorkSettings.fromConfig(undefined, undefined, false), container));

    return {
        repository: new DocumentRepository(),
        transport: transport,
        selectsSent: (): number => fakeConnections
            .flatMap((fakeConnection) => fakeConnection.executedStatements)
            .filter((statement) => statement.text.includes('from "documents"'))
            .length,
        selectParameters: (): readonly (readonly unknown[])[] => fakeConnections
            .flatMap((fakeConnection) => fakeConnection.executedStatements)
            .filter((statement) => statement.text.includes('from "documents"'))
            .map((statement) => statement.parameters),
    };
}

/** The contexts of the request-end warnings about tracked objects changed but never staged. */
function changedButUnstagedReports(transport: CapturingTransport): readonly unknown[]
{
    return transport.records()
        .map((record) => record.context)
        .filter((context) => context !== undefined && "changedObjectCount" in context);
}

afterEach(async () =>
{
    for (const manager of openManagers.splice(0))
    {
        await manager.shutdown();
    }

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }

    resetGlobalUnitOfWorkEngine();
    resetGlobalDatabaseManager();
});

describe("table repository tracking", () => {
    test("a find() for a row the request already holds returns the held object, edits included, without sending a query", async () => {
        const harness = buildHarness();

        await runInTestRequestScope(async () => {
            const firstRead = await harness.repository.find(1);

            firstRead!.title = "Edited in memory";

            const secondRead = await harness.repository.find(1);

            expect(secondRead).toBe(firstRead);
            expect(secondRead?.title).toBe("Edited in memory");
            // Only the first read reached the database: a query issued and
            // then discarded in favour of the held object fails here.
            expect(harness.selectsSent()).toBe(1);
        });
    });

    test("a find() with another spelling of a held row's key sends it as written and returns the held object, tracked under the key it was stored with", async () => {
        const harness = buildHarness();

        await runInTestRequestScope(async () => {
            const firstRead = await harness.repository.findOrFail(1);
            // A route parameter arrives as text. The server reads "01" as 1,
            // as the scripted answer does, so the row it returns is row 1.
            const respelledRead = await harness.repository.find("01" as never);

            expect(respelledRead).toBe(firstRead);
            // The spelling missed the identity map, which holds the row under
            // "1", so it cost one query, with the key sent as written.
            expect(harness.selectsSent()).toBe(2);
            expect(harness.selectParameters()[1]?.[0]).toBe("01");
        });
    });

    test("an edit made inside a loaded row's JSON cell is reported as changed at request end, and an untouched row is not", async () => {
        const harness = buildHarness();
        const editingRequest = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () => {
            const document = await harness.repository.find(1);

            document!.meta.labels.push("published");
        }, { store: editingRequest });

        editingRequest.dispose({ outcome: "completed" });

        const readingRequest = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () => {
            await harness.repository.find(1);
        }, { store: readingRequest });

        readingRequest.dispose({ outcome: "completed" });
        await log().flush();

        expect(changedButUnstagedReports(harness.transport)).toEqual([
            { changedObjectCount: 1, changedObjectsByTable: { documents: 1 } },
        ]);
    });
});
