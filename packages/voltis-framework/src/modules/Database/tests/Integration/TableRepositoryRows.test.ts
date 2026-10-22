import { afterEach, describe, expect, test } from "bun:test";

import { RowNotPersistedError } from "@voltis/modules/Database/Errors/RowNotPersistedError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * A table repository's new rows and its typing of stored ones. `make()`
 * builds a new row from the values given, sending nothing, and gives a
 * row of a table keyed by a defaulted uuid its key in the app — a
 * UUIDv7 — so the row has its key before it is committed; every other
 * key is left to the caller or the database. `persisted()` hands a row
 * back typed in full only once the unit of work holds a record of it,
 * since only then are its stored columns known.
 */

const members = table("members", { id: uuidPrimaryKey(), email: text() });
const tokens = table("tokens", { id: uuid().primaryKey(), label: text() });
const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const tallies = table("tallies", { id: serial().primaryKey(), label: text() });
const memberships = table(
    "memberships",
    { teamId: integer(), userId: integer(), role: text() },
    { primaryKey: ["teamId", "userId"] }
);

class MemberRepository extends TableRepository<typeof members>
{
    protected readonly table = members;
}

class TokenRepository extends TableRepository<typeof tokens>
{
    protected readonly table = tokens;
}

class OrderRepository extends TableRepository<typeof orders>
{
    protected readonly table = orders;
}

class TallyRepository extends TableRepository<typeof tallies>
{
    protected readonly table = tallies;
}

class MembershipRepository extends TableRepository<typeof memberships>
{
    protected readonly table = memberships;
}

/** A UUIDv7: the version nibble 7 and the RFC 9562 variant bits, in canonical lowercase form. */
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CANONICAL_UUID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";

const boundDatabases: FakeOrmDatabase[] = [];

/** A fresh fake per case, holding one order, so every statement a case reads is its own. */
function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind().hold("orders", [{ id: 1, reference: "R-1" }]);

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

describe("make()", () => {
    test("a row of a table keyed by a defaulted uuid, its key left out, is given a UUIDv7 key in the app, a new one each time", () => {
        bindDatabase();
        const repository = new MemberRepository();

        const first = repository.make({ email: "first@example.test" });
        const second = repository.make({ email: "second@example.test" });

        expect(first.id).toMatch(UUID_V7);
        expect(second.id).toMatch(UUID_V7);
        expect(second.id).not.toBe(first.id);
    });

    test("a key left undefined is given one too, as a key left out is", () => {
        bindDatabase();

        // An app compiles without exactOptionalPropertyTypes, so it can
        // pass an undefined key, which the framework's own types refuse.
        const member = new MemberRepository().make({ id: undefined, email: "member@example.test" } as { email: string });

        expect(member.id).toMatch(UUID_V7);
    });

    test("a key the caller gives is kept as given", () => {
        bindDatabase();

        expect(new MemberRepository().make({ id: CANONICAL_UUID, email: "member@example.test" }).id).toBe(CANONICAL_UUID);
    });

    test.each<[string, () => Record<string, unknown>]>([
        ["a uuid key with no default, which the caller must give", () => new TokenRepository().make({ label: "no key" } as never)],
        ["an identity key the database assigns on INSERT", () => new OrderRepository().make({ reference: "R-2" })],
        ["a serial key", () => new TallyRepository().make({ label: "first" })],
        ["a composite key", () => new MembershipRepository().make({ role: "owner" } as never)],
    ])("no key is made for %s", (_description, makeRow) => {
        bindDatabase();

        const row = makeRow();

        expect(Object.hasOwn(row, "id")).toBe(false);
        expect(Object.hasOwn(row, "teamId")).toBe(false);
    });

    test("the new row is a copy of the values given, so a later change to them leaves it as it was", () => {
        bindDatabase();
        const values = { reference: "R-2" };

        const order = new OrderRepository().make(values);

        values.reference = "changed after make()";

        expect(order).not.toBe(values);
        expect(order.reference).toBe("R-2");
    });

    test("make() sends nothing and records nothing: the row is written only once staged and committed, under the key make() gave it", async () => {
        const database = bindDatabase();
        const repository = new MemberRepository();

        await runInTestRequestScope(async () =>
        {
            const member = repository.make({ email: "member@example.test" });

            expect(database.statements()).toEqual([]);
            expect(() => repository.persisted(member)).toThrow(RowNotPersistedError);

            repository.stage(member);
            await database.engine.commit();

            const [inserted] = database.insertedRowsSoFar();

            expect(inserted?.tableName).toBe("members");
            expect(inserted?.cells.get("id")).toBe(member.id);
        });
    });
});

describe("persisted()", () => {
    test("a row the request loaded is handed back as the same object", async () => {
        bindDatabase();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);

            expect(repository.persisted(order)).toBe(order);
        });
    });

    test("a row made with make() is refused before the commit that inserts it, and handed back after it, keyed as the INSERT returned", async () => {
        const database = bindDatabase();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = repository.make({ reference: "R-2" });

            FailureCapture.thrown(() => repository.persisted(order), RowNotPersistedError);

            repository.stage(order);
            await database.engine.commit();

            const stored = repository.persisted(order);

            expect(stored).toBe(order as typeof stored);
            expect(stored.id).toBe(101);
        });
    });

    test.each<[string, (repository: OrderRepository) => Promise<object>]>([
        ["read with the query builder", async () => await db().from(orders).where(orders.id.eq(1)).firstOrFail()],
        ["read by the repository outside any request scope", async (repository) => await repository.findOrFail(1)],
    ])("a row %s is refused, since the unit of work holds no record of it", async (_description, readRow) => {
        bindDatabase();
        const repository = new OrderRepository();
        const row = await readRow(repository);

        const refusal = await runInTestRequestScope(async () => FailureCapture.thrown(() => repository.persisted(row as never), RowNotPersistedError));

        expect(refusal.code).toBe("database-row-not-persisted");
        expect(refusal.tableName).toBe("orders");
        expect(refusal.message).toContain("persisted() was called on a row of table 'orders' that the unit of work holds no record of");
        expect(refusal.message).toContain("Call commit() first, then persisted(row).");
    });

    test("outside any request scope no commit's deletion is known, so a row the unit of work holds no record of is refused with RowNotPersistedError", async () => {
        bindDatabase();
        const repository = new OrderRepository();
        const order = await repository.findOrFail(1);

        const refusal = FailureCapture.thrown(() => repository.persisted(order), RowNotPersistedError);

        expect(refusal.code).toBe("database-row-not-persisted");
    });

    test("a row a commit of this request deleted is refused with UntrackedRowError: deleted-by-commit, since it has no stored columns left", async () => {
        const database = bindDatabase();
        const repository = new OrderRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);

            repository.remove(order);
            await database.engine.commit();

            return FailureCapture.thrown(() => repository.persisted(order), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["deleted-by-commit", "orders", null]);
        expect(refusal.message).toContain("The unit of work no longer holds a row of table 'orders': a commit of this request deleted its stored row");
        expect(database.writeStatements()).toEqual(['delete from "orders" where "orders"."id" = any($1)']);
    });
});
