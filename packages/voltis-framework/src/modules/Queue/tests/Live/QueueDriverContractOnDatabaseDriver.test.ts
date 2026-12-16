import { afterAll, beforeAll, test } from "bun:test";

import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveQueueStore } from "#voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { runQueueDriverContract } from "#voltis/modules/Testing/Internal/Queue/QueueDriverContract";

// This file binds the queue driver contract to the database driver, on real
// Postgres: its cases are the contract's own, declared by
// runQueueDriverContract(), the same ones QueueDriverContractOnInMemoryDriver
// binds to the in-memory driver. So the worker and scheduler suites that run
// on the in-memory driver rest on behaviour the database driver keeps too,
// with real row locks, real timestamps and real moves between the tables.
//
// Runs only under the open gate (`bun run test:queue:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_driver_contract" });

let store: LiveQueueStore | null = null;

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-driver-contract" });
});

afterAll(async () =>
{
    await store?.close();
    await harness.stop();
});

runQueueDriverContract({
    describeLabel: "DatabaseQueueDriver",
    test: liveTest,
    openDriver: async function()
    {
        if (store === null)
        {
            throw new Error("The live queue store was not opened, so the database driver has no tables to run against.");
        }

        await store.empty();

        return store.driver;
    },
});
