import { describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionToken } from "#voltis/modules/Session/Internal/SessionToken";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import { InMemorySessionDriver } from "#voltis/modules/Testing/Internal/Session/InMemorySessionDriver";

/**
 * What the in-memory session driver offers beyond the driver contract,
 * which `Session/tests/Unit/InMemorySessionDriverContract.test.ts` holds
 * it to: the calls it records, the failures a case schedules, seeding a
 * record unchecked, and a prune chunk small enough to see.
 */

const NOW: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

function recordWith(overrides: Partial<SessionRecord> = {}): SessionRecord
{
    return {
        id: Bun.randomUUIDv7(),
        tokenHash: SessionToken.issue().hash,
        userId: 1,
        values: { "cart.coupon": "SPRING" },
        ipAddress: null,
        userAgent: null,
        createdAt: NOW,
        lastActivityAt: NOW,
        expiresAt: NOW.plus({ days: 1 }),
        ...overrides,
    };
}

describe("InMemorySessionDriver — what a case observes", () =>
{
    test("every call is recorded by its verb, in order, so a case can assert that a request ran no query", async () =>
    {
        const driver = new InMemorySessionDriver();
        const record = recordWith();

        await driver.create(record);
        await driver.find(record.tokenHash);
        await driver.find(record.tokenHash);

        expect(driver.calls.map((call) => call.verb)).toEqual(["create", "find", "find"]);
        expect(driver.callsOf("find")).toBe(2);
        expect(driver.callsOf("save")).toBe(0);

        driver.clearCalls();

        expect(driver.calls).toEqual([]);
    });

    test("failNext() makes the next call of one verb throw what it was given, once, and records the call", async () =>
    {
        const driver = new InMemorySessionDriver();
        const storeDown = new Error("the store is down");

        driver.failNext("find", storeDown);

        await expect(driver.find(SessionToken.issue().hash)).rejects.toBe(storeDown);
        expect((await driver.find(SessionToken.issue().hash)).outcome).toBe("none");
        expect(driver.callsOf("find")).toBe(2);
    });

    test("a failure scheduled for one verb leaves every other verb alone", async () =>
    {
        const driver = new InMemorySessionDriver();

        driver.failNext("save", new Error("a failed save"));

        await driver.create(recordWith());

        expect(driver.storedRecords()).toHaveLength(1);
    });

    test("seed() stores a record as it is, with no check made of it, as a row edited by hand is stored", async () =>
    {
        const driver = new InMemorySessionDriver();
        const handEdited = recordWith({ values: JSON.parse('{"__proto__": {"isAdmin": true}}') });

        driver.seed(handEdited);

        const finding = await driver.find(handEdited.tokenHash);

        expect(finding.outcome === "found" && Object.hasOwn(finding.record.values, "__proto__")).toBe(true);
        expect(driver.calls.map((call) => call.verb)).toEqual(["find"]);
    });

    test("create() refuses a second session with the same id or the same token hash, as the table's unique indexes do", async () =>
    {
        const driver = new InMemorySessionDriver();
        const record = recordWith();

        await driver.create(record);

        await expect(driver.create(recordWith({ id: record.id }))).rejects.toThrow("already stored");
        await expect(driver.create(recordWith({ tokenHash: record.tokenHash }))).rejects.toThrow("already stored");
    });

    test("what a read hands back is a copy, so changing it changes nothing stored", async () =>
    {
        const driver = new InMemorySessionDriver();
        const record = recordWith({ values: { "cart.items": [{ sku: "A" }] } });

        await driver.create(record);

        const finding = await driver.find(record.tokenHash);
        const readItems = (finding.outcome === "found" ? finding.record.values["cart.items"] : []) as { sku: string }[];

        (readItems[0] as { sku: string }).sku = "CHANGED";

        expect(driver.storedRecord(record.id)?.values["cart.items"]).toEqual([{ sku: "A" }]);
    });

    test("markUnreadable() makes find() answer unreadable for that row alone, naming the field, as the database driver does for a row outside its domain", async () =>
    {
        const driver = new InMemorySessionDriver();
        const marked = recordWith();
        const other = recordWith();

        driver.seed(marked);
        driver.seed(other);
        driver.markUnreadable(marked.id, "expires_at");

        expect(await driver.find(marked.tokenHash)).toEqual({ outcome: "unreadable", field: "expires_at" });
        expect((await driver.find(other.tokenHash)).outcome).toBe("found");
        expect(driver.storedRecord(marked.id)?.id).toBe(marked.id);
    });

    test("storedLease() shows the lease a lock holds, and null for an id no session has", async () =>
    {
        const driver = new InMemorySessionDriver();
        const record = recordWith();
        const until = NOW.plus({ seconds: 30 });
        const owner = Bun.randomUUIDv7();

        await driver.create(record);
        await driver.acquireLock(record.id, record.tokenHash, owner, NOW, until);

        expect(driver.storedLease(record.id)?.lockOwner).toBe(owner);
        expect(driver.storedLease(record.id)?.lockedUntil?.equals(until)).toBe(true);
        expect(driver.storedLease(Bun.randomUUIDv7())).toBeNull();
    });
});

describe("InMemorySessionDriver — pruning a chunk at a time", () =>
{
    test("each chunk deletes up to the chunk size, and the prune stops once shouldStop says so between chunks", async () =>
    {
        const driver = new InMemorySessionDriver(SessionUserIdType.Bigint, 2);
        let chunksAskedAbout = 0;

        for (let index = 0; index < 5; index += 1)
        {
            await driver.create(recordWith({ expiresAt: NOW }));
        }

        const deleted = await driver.deleteExpired(NOW, NOW.minus({ days: 7 }), () =>
        {
            chunksAskedAbout += 1;

            return chunksAskedAbout === 1;
        });

        expect(deleted).toBe(2);
        expect(chunksAskedAbout).toBe(1);
        expect(driver.storedRecords()).toHaveLength(3);
    });

    test("with no stop asked, it goes on until a chunk comes back short", async () =>
    {
        const driver = new InMemorySessionDriver(SessionUserIdType.Bigint, 2);

        for (let index = 0; index < 5; index += 1)
        {
            await driver.create(recordWith({ expiresAt: NOW }));
        }

        expect(await driver.deleteExpired(NOW, NOW.minus({ days: 7 }), () => false)).toBe(5);
        expect(driver.storedRecords()).toHaveLength(0);
    });
});
