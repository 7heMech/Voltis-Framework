import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How a table repository's reads are tracked by the request's unit of
 * work: a row this request already holds is answered from the identity
 * map without a query, and a loaded row's snapshot shares nothing with
 * the row, so an edit made inside one of its cells is seen.
 */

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

const boundDatabases: FakeDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

function buildHarness(): TrackingHarness
{
    // The manager logs, at shutdown as at work, so every harness boots a
    // capturing logger first.
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeDatabase.bind({ withUnitOfWork: true, fallbackApplicationName: "test-app" });

    boundDatabases.push(database);
    database.prepareEachConnection((fakeConnection) =>
    {
        // Fresh row objects on every execution, as a real server sends:
        // a cell edited after one read never leaks into the next.
        fakeConnection.scriptComputedResultFor('from "documents"', () => ({
            rows: [{ c0: 1, c1: "Draft", c2: { labels: ["draft"] } }],
            affectedCount: 1,
            columnNames: ["c0", "c1", "c2"],
        }));
    });

    const documentSelects = () => database.statements().filter((statement) => statement.text.includes('from "documents"'));

    return {
        repository: new DocumentRepository(),
        transport: transport,
        selectsSent: (): number => documentSelects().length,
        selectParameters: (): readonly (readonly unknown[])[] => documentSelects().map((statement) => statement.parameters),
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
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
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
