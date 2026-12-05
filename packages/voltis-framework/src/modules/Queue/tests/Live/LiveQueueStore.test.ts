import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendCount, waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveQueueStore } from "@voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * The shared live queue store every driver-level live queue suite builds
 * on: the queue's tables installed in the test file's own schema, the database
 * driver over them, and reads that see what is stored. If a link fails
 * here, those suites would test the wrong tables, or none.
 *
 * Runs only under the open gate (`bun run test:queue:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_live_store" });

/** Whether a table of `tableName` exists in the test file's schema. */
async function tableExistsInFileSchema(tableName: string): Promise<boolean>
{
    const result = await harness.adminExecute("select to_regclass($1)::text as found", [`"${harness.schemaName}"."${tableName}"`]);

    return result.rows[0]?.["found"] !== null;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("LiveQueueStore", () =>
{
    liveTest("open() installs the four tables in the test file's schema, under their default names", async () =>
    {
        const store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-store-defaults" });

        try
        {
            for (const tableName of ["jobs", "failed_jobs", "finished_jobs", "job_schedules"])
            {
                expect(await tableExistsInFileSchema(tableName)).toBe(true);
            }

            expect(store.qualifiedName("failed")).toBe(`"${harness.schemaName}"."failed_jobs"`);
        }
        finally
        {
            await store.close();
        }
    });

    liveTest("a job its driver pushes is read back from the test file's own jobs table, and empty() clears it", async () =>
    {
        const store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-store-push" });

        try
        {
            await store.empty();
            await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

            expect(await store.countOf("jobs")).toBe(1);
            expect((await store.rowsOf("jobs", "id"))[0]?.["id"]).toBe(TestJobEnvelopes.idAt(1));

            await store.empty();

            expect(await store.countOf("jobs")).toBe(0);
        }
        finally
        {
            await store.close();
        }
    });

    liveTest("configured table names are the ones installed and read", async () =>
    {
        const store = await LiveQueueStore.open(harness, {
            applicationName: "voltis-live-queue-store-names",
            tableNames: { jobs: "store_jobs", failed: "store_failed", finished: "store_finished", schedules: "store_schedules" },
        });

        try
        {
            await store.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }));

            expect(await tableExistsInFileSchema("store_jobs")).toBe(true);
            expect(store.qualifiedName("jobs")).toBe(`"${harness.schemaName}"."store_jobs"`);
            expect(await store.countOf("jobs")).toBe(1);
        }
        finally
        {
            await store.close();
        }
    });

    liveTest("close() shuts the manager's pool, so no backend of the store's is left on the server", async () =>
    {
        const applicationName = "voltis-live-queue-store-close";
        const store = await LiveQueueStore.open(harness, { applicationName: applicationName });

        await store.driver.requireReady();

        expect(await backendCount(harness, applicationName)).toBeGreaterThan(0);

        await store.close();
        await waitUntil(async () => await backendCount(harness, applicationName) === 0, "the store's backends to leave");
    });
});
