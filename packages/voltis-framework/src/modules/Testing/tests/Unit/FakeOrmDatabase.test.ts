import { afterEach, describe, expect, test } from "bun:test";

import { db } from "@voltis/modules/Database/Helpers/db";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * The fake the ORM suites run against: it answers a select from a held
 * table with the rows the statement's first key comparison finds, an
 * INSERT … RETURNING with the row it sent and the key it gave it, and a
 * failed fragment with the error the test chose — so a suite's
 * assertions rest on answers shaped like the database's.
 */

const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const tags = table("tags", { id: uuid().primaryKey(), label: text() });

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(options: { readonly withReadReplica?: boolean } = {}): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind(options)
        .hold("orders", [{ id: 1, reference: "R-1" }, { id: 2, reference: "R-2" }]);

    boundDatabases.push(database);

    return database;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("FakeOrmDatabase", () => {
    test("a select answers the rows its first key comparison finds — one key or a list — and every held row without one", async () => {
        bindDatabase();

        const byKey = await db().from(orders).where(orders.id.eq(2)).get();
        const byList = await db().from(orders).where(orders.id.in([2, 1])).get();
        const unconditioned = await db().from(orders).get();

        expect(byKey).toEqual([{ id: 2, reference: "R-2" }]);
        // Rows come back in the order they were held: the fake orders
        // nothing, so a suite pins ordering by the statement text.
        expect(byList.map((row) => row.id)).toEqual([1, 2]);
        expect(unconditioned).toHaveLength(2);
    });

    test("an INSERT gives each row the next generated key, or the key it sent, and holds it for a later select", async () => {
        const database = bindDatabase();

        const [generated] = await db().insert(orders).values({ reference: "R-3" }).returning().get();
        const [sent] = await db().insert(tags).values({ id: "tag-1", label: "blue" }).returning().get();

        expect(generated).toEqual({ id: 101, reference: "R-3" });
        expect(sent).toEqual({ id: "tag-1", label: "blue" });
        expect(database.insertedRowsSoFar().map((inserted) => [inserted.tableName, inserted.key])).toEqual([["orders", 101], ["tags", "tag-1"]]);
        expect(await db().from(orders).where(orders.id.eq(101)).get()).toEqual([{ id: 101, reference: "R-3" }]);
    });

    test("a statement containing a failed fragment rejects with the chosen error, and others still answer", async () => {
        const database = bindDatabase();
        const refusal = new Error("the scripted failure");

        database.failStatementsContaining('insert into "orders"', refusal);

        const failure = await db().insert(orders).values({ reference: "R-4" }).returning().get().then(() => null, (error: unknown) => error);

        expect(failure).toBe(refusal);
        expect(await db().from(orders).where(orders.id.eq(1)).get()).toEqual([{ id: 1, reference: "R-1" }]);
    });

    test("a failure set for the next statement alone is spent by it, and the same statement answers after", async () => {
        const database = bindDatabase();
        const refusal = new Error("the one scripted failure");

        database.failNextStatementContaining('from "orders"', refusal);

        const failure = await db().from(orders).get().then(() => null, (error: unknown) => error);

        expect(failure).toBe(refusal);
        expect(await db().from(orders).get()).toHaveLength(2);
    });

    test("every statement is recorded with the side of the connection it ran on", async () => {
        const database = bindDatabase({ withReadReplica: true });

        await db().from(orders).get();
        await db().write.from(orders).get();

        expect(database.statements().map((statement) => statement.side)).toEqual([ConnectionSide.Read, ConnectionSide.Write]);
        expect(database.writeStatements()).toEqual([]);
    });
});
