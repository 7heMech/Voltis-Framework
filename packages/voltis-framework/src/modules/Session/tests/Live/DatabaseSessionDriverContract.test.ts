import { afterAll, beforeAll, test } from "bun:test";

import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LiveSessionStore } from "#voltis/modules/Testing/Internal/Session/LiveSessionStore";
import { runSessionDriverContract } from "#voltis/modules/Testing/Internal/Session/SessionDriverContract";

// This file binds the session driver contract to the database driver, on
// real Postgres: its cases are the contract's own, the same ones
// InMemorySessionDriverContract binds to the in-memory driver. So the
// session's integration suites, which run on the in-memory driver, rest
// on what the database driver does, with real fences, real jsonb merges
// and a real uuid column.
//
// Runs only under the open gate (`bun run test:session:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_driver_contract" });

let bigintStore: LiveSessionStore | null = null;
let uuidStore: LiveSessionStore | null = null;

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    bigintStore = await LiveSessionStore.open(harness, { applicationName: "voltis-live-session-contract", userIdType: SessionUserIdType.Bigint });
    uuidStore = await LiveSessionStore.open(harness, {
        applicationName: "voltis-live-session-contract-uuid",
        userIdType: SessionUserIdType.Uuid,
        tableName: "uuid_sessions",
    });
});

afterAll(async () =>
{
    await bigintStore?.close();
    await uuidStore?.close();
    await harness.stop();
});

/** The store's driver over an empty table, or a loud failure when the store never opened. */
async function emptiedDriverOf(store: LiveSessionStore | null): Promise<LiveSessionStore["driver"]>
{
    if (store === null)
    {
        throw new Error("The live session store was not opened, so the database driver has no table to run against.");
    }

    await store.empty();

    return store.driver;
}

runSessionDriverContract({
    describeLabel: "DatabaseSessionDriver, bigint user ids",
    test: liveTest,
    userIdType: SessionUserIdType.Bigint,
    createDriver: async () => await emptiedDriverOf(bigintStore),
});

runSessionDriverContract({
    describeLabel: "DatabaseSessionDriver, uuid user ids",
    test: liveTest,
    userIdType: SessionUserIdType.Uuid,
    createDriver: async () => await emptiedDriverOf(uuidStore),
});
