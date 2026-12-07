import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LiveSessionStore } from "@voltis/modules/Testing/Internal/Session/LiveSessionStore";

// LiveSessionStore, which the session's live suites run against: it must
// install the table in the test file's own schema, read and count rows through
// the admin connection, empty the table between cases, and hand out a
// second driver over the same table.
//
// Runs only under the open gate (`bun run test:session:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_live_store" });

let store: LiveSessionStore | null = null;

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveSessionStore.open(harness, { applicationName: "voltis-live-session-store", userIdType: SessionUserIdType.Uuid, tableName: "web_sessions" });
});

afterAll(async () =>
{
    await store?.close();
    await harness.stop();
});

describe("LiveSessionStore", () =>
{
    liveTest("it installs the named table in the test file's schema, and what one driver writes the other driver, the row reads and the count all see", async () =>
    {
        const openStore = store as LiveSessionStore;
        const now = Instant.fromIso("2026-11-16T12:00:00.000Z");
        const issued = SessionToken.issue();
        const id = Bun.randomUUIDv7();

        expect(openStore.qualifiedTable()).toBe(`"${harness.schemaName}"."web_sessions"`);

        await openStore.driver.create({
            id: id,
            tokenHash: issued.hash,
            userId: "0197a77e-1000-7000-8000-00000000ada1",
            values: {},
            ipAddress: null,
            userAgent: null,
            createdAt: now,
            lastActivityAt: now,
            expiresAt: now.plus({ days: 1 }),
        });

        expect((await openStore.anotherDriver().find(issued.hash)).outcome).toBe("found");
        expect((await openStore.rows()).map((row) => row["id"])).toEqual([id]);
        expect(await openStore.rowCount()).toBe(1);

        await openStore.empty();

        expect(await openStore.rowCount()).toBe(0);
    });
});
