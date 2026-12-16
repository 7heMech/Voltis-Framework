import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionToken } from "#voltis/modules/Session/Internal/SessionToken";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LiveSessionStore } from "#voltis/modules/Testing/Internal/Session/LiveSessionStore";

// The prune on real Postgres, at a size that takes more than one chunk:
// the database driver deletes 5,000 sessions per statement, asks whether
// to stop between statements, and never touches a live session. A prune
// that stops leaves the rest for the next one.
//
// Runs only under the open gate (`bun run test:session:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_prune" });

const NOW: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

const IDLE_SINCE: Instant = NOW.minus({ days: 7 });

const EXPIRED_COUNT = 12_000;

let store: LiveSessionStore | null = null;

function openStore(): LiveSessionStore
{
    if (store === null)
    {
        throw new Error("The live session store was not opened.");
    }

    return store;
}

/** Inserts `count` sessions past their deadline in one statement, half of them idle as well. */
async function insertExpiredSessions(count: number): Promise<void>
{
    await harness.adminExecute(
        `insert into ${openStore().qualifiedTable()} (id, token_hash, user_id, payload, created_at, last_activity_at, expires_at) `
        + "select gen_random_uuid(), encode(sha512(convert_to('expired-' || series, 'UTF8')), 'hex'), null, '{}'::jsonb, "
        + "to_timestamp($1::double precision / 1000) - interval '40 days', "
        + "case when series % 2 = 0 then to_timestamp($1::double precision / 1000) - interval '8 days' "
        + "else to_timestamp($1::double precision / 1000) - interval '1 day' end, "
        + "to_timestamp($1::double precision / 1000) - interval '1 minute' "
        + "from generate_series(1, $2::int) as series",
        [NOW.toEpochMilliseconds(), count]
    );
}

/** Creates a live session through the driver, and answers its id. */
async function createdLiveSession(): Promise<string>
{
    const id = Bun.randomUUIDv7();

    await openStore().driver.create({
        id: id,
        tokenHash: SessionToken.issue().hash,
        userId: 42,
        values: {},
        ipAddress: null,
        userAgent: null,
        createdAt: NOW,
        lastActivityAt: NOW.minus({ days: 7 }).plus({ milliseconds: 1 }),
        expiresAt: NOW.plus({ milliseconds: 1 }),
    });

    return id;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveSessionStore.open(harness, { applicationName: "voltis-live-session-prune", userIdType: SessionUserIdType.Bigint });
});

beforeEach(async () =>
{
    await store?.empty();
});

afterAll(async () =>
{
    await store?.close();
    await harness.stop();
});

describe("pruning expired sessions", () =>
{
    liveTest("a prune runs chunk after chunk until none is left, deleting every expired session and keeping live ones a millisecond from either deadline", async () =>
    {
        await insertExpiredSessions(EXPIRED_COUNT);

        const liveIds = [await createdLiveSession(), await createdLiveSession()];
        let chunksAsked = 0;

        expect(await openStore().driver.deleteExpired(NOW, IDLE_SINCE, () =>
        {
            chunksAsked += 1;

            return false;
        })).toBe(EXPIRED_COUNT);
        expect(chunksAsked).toBe(2);
        expect((await openStore().rows()).map((row) => row["id"]).toSorted()).toEqual(liveIds.toSorted());
    }, 60_000);

    liveTest("a prune told to stop after its first chunk deletes 5,000 and leaves the rest for the next prune", async () =>
    {
        await insertExpiredSessions(EXPIRED_COUNT);

        expect(await openStore().driver.deleteExpired(NOW, IDLE_SINCE, () => true)).toBe(5_000);
        expect(await openStore().rowCount()).toBe(EXPIRED_COUNT - 5_000);
        expect(await openStore().driver.deleteExpired(NOW, IDLE_SINCE, () => false)).toBe(EXPIRED_COUNT - 5_000);
        expect(await openStore().rowCount()).toBe(0);
    }, 60_000);
});
