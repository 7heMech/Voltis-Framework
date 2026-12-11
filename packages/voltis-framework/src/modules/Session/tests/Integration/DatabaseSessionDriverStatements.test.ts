import { afterEach, describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { DatabaseSessionDriver } from "#voltis/modules/Session/Drivers/Database/DatabaseSessionDriver";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import type { SessionSave } from "#voltis/modules/Session/Types/SessionSave";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The statements the database driver sends for a request's one save. Its
 * keys and values are bound as one array and one document, so the
 * statement's text is the same whatever a request changed: a value's key
 * never reaches the SQL text, and the server sees one statement shape,
 * however many keys there are.
 */

const NOW: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

const fakeDatabases: FakeDatabase[] = [];

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }
});

/** A driver over a fake database that answers every write as having changed one row, with the fake to read its statements back. */
function driverOverFake(): { readonly driver: DatabaseSessionDriver; readonly fakeDatabase: FakeDatabase }
{
    ensureTestLoggerBootstrapped();

    const fakeDatabase = FakeDatabase.create({ defaultResult: { rows: [], affectedCount: 1 } });

    fakeDatabases.push(fakeDatabase);

    return { driver: new DatabaseSessionDriver(fakeDatabase.manager.connection(), "sessions", SessionUserIdType.Bigint), fakeDatabase: fakeDatabase };
}

/** A save removing `removedKeys` and changing `changedValues`, changing nothing else. */
function saveChanging(removedKeys: readonly string[], changedValues: SessionSave["changedValues"]): SessionSave
{
    return {
        sessionId: "0197a77e-3000-7000-8000-000000000001",
        loadedTokenHash: "a".repeat(128),
        removedKeys: removedKeys,
        changedValues: changedValues,
        token: { change: "unchanged" },
        user: { change: "unchanged" },
        deadline: { change: "unchanged" },
        lastActivityAt: NOW,
        ipAddress: null,
        userAgent: null,
    };
}

describe("DatabaseSessionDriver — the save statement", () =>
{
    test("one key or ten, removed or changed, the save is one statement with the same text, and no key appears in it", async () =>
    {
        const { driver, fakeDatabase } = driverOverFake();
        const tenKeys = Array.from({ length: 10 }, (_, index) => `cart.item_${index}`);

        await driver.save(saveChanging([], { "cart.coupon": "SPRING" }));
        await driver.save(saveChanging(tenKeys, Object.fromEntries(tenKeys.map((key, index) => [`${key}_new`, index]))));
        await driver.save(saveChanging(["cart.coupon"], {}));

        const texts = fakeDatabase.statements().map((statement) => statement.text);

        expect(texts).toHaveLength(3);
        expect(new Set(texts).size).toBe(1);
        expect(texts[0]).not.toContain("cart.");
        expect(texts[0]).toContain("::text[]");
        expect(texts[0]).toContain("::jsonb");
    });

    test("the keys and values travel as binds: the removed keys as one array, the changed values as one document", async () =>
    {
        const { driver, fakeDatabase } = driverOverFake();

        await driver.save(saveChanging(["cart.old", "notice.status"], { "cart.coupon": "SPRING", "cart.items": [1, 2] }));

        const parameters = fakeDatabase.statements()[0]?.parameters ?? [];

        expect(parameters).toContainEqual(["cart.old", "notice.status"]);
        expect(parameters.some((parameter) => JSON.stringify(parameter).includes("SPRING"))).toBe(true);
    });
});
