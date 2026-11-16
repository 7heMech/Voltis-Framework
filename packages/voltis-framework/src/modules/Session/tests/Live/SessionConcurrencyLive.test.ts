import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import type { SessionSave } from "@voltis/modules/Session/Types/SessionSave";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LiveSessionStore } from "@voltis/modules/Testing/Internal/Session/LiveSessionStore";

// Requests of one session racing each other on real Postgres, through
// the database driver: what the in-memory driver can only imitate. Two
// saves of different values must both stand, of two rotations exactly one
// may, a session revoked while a request ran must never come back, and
// of many requests asking for a session's lock at once exactly one gets
// it.
//
// Runs only under the open gate (`bun run test:session:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_concurrency" });

const NOW: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

/** How many times each race runs, so a lucky ordering cannot pass for a guarantee. */
const ROUNDS = 25;

let store: LiveSessionStore | null = null;

/** The open store, or a loud failure when it never opened. */
function openStore(): LiveSessionStore
{
    if (store === null)
    {
        throw new Error("The live session store was not opened.");
    }

    return store;
}

/** A stored session, created through the driver as a first write creates one. */
async function createdSession(values: SessionRecord["values"] = {}): Promise<SessionRecord>
{
    const record: SessionRecord = {
        id: Bun.randomUUIDv7(),
        tokenHash: SessionToken.issue().hash,
        userId: 42,
        values: values,
        ipAddress: null,
        userAgent: null,
        createdAt: NOW,
        lastActivityAt: NOW,
        expiresAt: NOW.plus({ days: 30 }),
    };

    await openStore().driver.create(record);

    return record;
}

/** A save of `record`, fenced on the hash it was loaded by, changing `changedValues`. */
function saveOf(record: SessionRecord, changedValues: SessionSave["changedValues"], token: SessionSave["token"] = { change: "unchanged" }): SessionSave
{
    return {
        sessionId: record.id,
        loadedTokenHash: record.tokenHash,
        removedKeys: [],
        changedValues: changedValues,
        token: token,
        user: { change: "unchanged" },
        deadline: { change: "unchanged" },
        lastActivityAt: NOW,
        ipAddress: null,
        userAgent: null,
    };
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveSessionStore.open(harness, { applicationName: "voltis-live-session-concurrency", userIdType: SessionUserIdType.Bigint });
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

describe("saves racing on one session", () =>
{
    liveTest("two requests saving different values at once both stand, every round, through two drivers on one pool", async () =>
    {
        for (let round = 0; round < ROUNDS; round += 1)
        {
            const record = await createdSession({ "cart.coupon": "BEFORE" });
            const outcomes = await Promise.all([
                openStore().driver.save(saveOf(record, { "cart.items": [round] })),
                openStore().anotherDriver().save(saveOf(record, { "notice.status": `round ${round}` })),
            ]);
            const stored = await openStore().driver.find(record.tokenHash);

            expect([round, outcomes]).toEqual([round, [{ outcome: "applied" }, { outcome: "applied" }]]);
            expect(stored.outcome === "found" ? stored.record.values : null).toEqual({
                "cart.coupon": "BEFORE",
                "cart.items": [round],
                "notice.status": `round ${round}`,
            });
        }
    });

    liveTest("of two rotations racing from the same loaded ID, exactly one stands every round, and the other writes nothing", async () =>
    {
        for (let round = 0; round < ROUNDS; round += 1)
        {
            const record = await createdSession();
            const first = SessionToken.issue();
            const second = SessionToken.issue();
            const outcomes = await Promise.all([
                openStore().driver.save(saveOf(record, { "rotation.by": "first" }, { change: "rotated", tokenHash: first.hash })),
                openStore().anotherDriver().save(saveOf(record, { "rotation.by": "second" }, { change: "rotated", tokenHash: second.hash })),
            ]);
            const winner = outcomes[0]?.outcome === "applied" ? { hash: first.hash, by: "first" } : { hash: second.hash, by: "second" };
            const stored = await openStore().driver.find(winner.hash);

            expect([round, outcomes.map((outcome) => outcome.outcome).toSorted()]).toEqual([round, ["applied", "superseded"]]);
            expect(stored.outcome === "found" ? stored.record.values : null).toEqual({ "rotation.by": winner.by });
            expect((await openStore().driver.find(record.tokenHash)).outcome).toBe("none");
        }
    });

    liveTest("a session revoked while a request of it ran is never stored again by that request's save, touch or delete", async () =>
    {
        const record = await createdSession({ "cart.coupon": "SPRING" });

        expect(await openStore().driver.deleteById(record.id)).toBe(1);
        expect(await openStore().driver.save(saveOf(record, { "cart.coupon": "LATE" }))).toEqual({ outcome: "superseded" });
        expect(await openStore().driver.touch(record.id, record.tokenHash, { at: NOW, ipAddress: null, userAgent: null })).toEqual({ outcome: "superseded" });
        expect(await openStore().driver.delete(record.id, record.tokenHash)).toEqual({ outcome: "superseded" });
        expect(await openStore().rowCount()).toBe(0);
    });

    liveTest("a revocation racing a save leaves no row, whichever lands first", async () =>
    {
        for (let round = 0; round < ROUNDS; round += 1)
        {
            const record = await createdSession();

            await Promise.all([
                openStore().driver.save(saveOf(record, { "cart.items": [round] })),
                openStore().anotherDriver().deleteForUser(42, null),
            ]);

            expect([round, await openStore().rowCount()]).toEqual([round, 0]);
        }
    });
});

describe("the lock under contention", () =>
{
    liveTest("of eight requests asking for one session's lock at once, exactly one gets it, every round", async () =>
    {
        for (let round = 0; round < ROUNDS; round += 1)
        {
            const record = await createdSession();
            const owners = Array.from({ length: 8 }, () => Bun.randomUUIDv7());
            const outcomes = await Promise.all(owners.map(async (owner, index) =>
            {
                const driver = index % 2 === 0 ? openStore().driver : openStore().anotherDriver();

                return await driver.acquireLock(record.id, record.tokenHash, owner, NOW, NOW.plus({ seconds: 30 }));
            }));
            const acquiredBy = owners.filter((_, index) => outcomes[index]?.outcome === "acquired");
            const lockRow = (await openStore().rows()).find((row) => row["id"] === record.id);

            expect([round, acquiredBy.length]).toEqual([round, 1]);
            expect(lockRow?.["lock_owner"]).toBe(acquiredBy[0]);
        }
    });

    liveTest("once its holder releases it, exactly one of the requests asking again gets it", async () =>
    {
        const record = await createdSession();
        const holder = Bun.randomUUIDv7();

        await openStore().driver.acquireLock(record.id, record.tokenHash, holder, NOW, NOW.plus({ seconds: 30 }));
        expect(await openStore().driver.releaseLock(record.id, holder)).toEqual({ outcome: "released" });

        const outcomes = await Promise.all(Array.from({ length: 8 }, async (_, index) =>
        {
            return await (index % 2 === 0 ? openStore().driver : openStore().anotherDriver())
                .acquireLock(record.id, record.tokenHash, Bun.randomUUIDv7(), NOW, NOW.plus({ seconds: 30 }));
        }));

        expect(outcomes.filter((outcome) => outcome.outcome === "acquired")).toHaveLength(1);
    });
});
