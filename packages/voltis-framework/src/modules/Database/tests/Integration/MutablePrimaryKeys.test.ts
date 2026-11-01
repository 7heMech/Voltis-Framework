import { afterEach, describe, expect, test } from "bun:test";

import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

const rows = table("mutable_key_rows", { id: text().array().primaryKey(), body: text() });

class MutableKeyRepository extends TableRepository<typeof rows>
{
    protected readonly table = rows;
}

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind().hold("mutable_key_rows", [
        { id: ["owner"], body: "owner original" },
        { id: ["victim"], body: "victim original" },
    ]);

    boundDatabases.push(database);

    return database;
}

afterEach(async () => {
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

// Key arrays are readonly in TypeScript; reflection exercises edits from untyped callers.
describe("mutable primary keys keep the recorded row identity", () => {
    test("editing a finder's input array while its SELECT runs cannot redirect the lookup", async () => {
        const database = bindDatabase();
        const repository = new MutableKeyRepository();
        const key = ["owner"];

        database.whileAnsweringNextStatementContaining('from "mutable_key_rows"', () => { key[0] = "victim"; });

        await runInTestRequestScope(async () =>
        {
            const owner = await repository.findOrFail(key);

            expect(owner.body).toBe("owner original");
            expect(database.statements().at(-1)?.parameters[0]).toEqual(["owner"]);
        });
    });

    test.each(["before staging", "after staging"] as const)("an array edited %s is refused before any SQL and can be restored for a safe retry", async (editTiming) => {
        const database = bindDatabase();
        const repository = new MutableKeyRepository();

        await runInTestRequestScope(async () =>
        {
            const owner = await repository.findOrFail(["owner"]);

            owner.body = "owner edited";

            if (editTiming === "before staging")
            {
                Reflect.set(owner.id, "0", "victim");
            }

            repository.stage(owner);

            if (editTiming === "after staging")
            {
                Reflect.set(owner.id, "0", "victim");
            }

            const statementCount = database.statements().length;
            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), ImmutableColumnChangedError);

            expect([refusal.tableName, refusal.columnName, refusal.columnKind]).toEqual(["mutable_key_rows", "id", "primary-key"]);
            expect(database.statements()).toHaveLength(statementCount);

            Reflect.set(owner.id, "0", "owner");
            await database.engine.commit();
        });

        expect(database.statements().at(-1)?.parameters).toEqual(["owner edited", ["owner"]]);
    });

    test("an edit after planning cannot change the UPDATE's key parameter or the next commit's original", async () => {
        const database = bindDatabase();
        const repository = new MutableKeyRepository();

        await runInTestRequestScope(async () =>
        {
            const owner = await repository.findOrFail(["owner"]);

            owner.body = "planned owner edit";
            repository.stage(owner);
            database.whileAnsweringNextStatementContaining('update "mutable_key_rows"', () => { Reflect.set(owner.id, "0", "victim"); });
            await database.engine.commit();

            expect(database.statements().at(-1)?.parameters).toEqual(["planned owner edit", ["owner"]]);

            repository.stage(owner);

            const statementCount = database.statements().length;

            await FailureCapture.rejection(async () => await database.engine.commit(), ImmutableColumnChangedError);
            expect(database.statements()).toHaveLength(statementCount);
            database.engine.discard();
            Reflect.set(owner.id, "0", "owner");
        });
    });

    test("removing a row after an in-place key edit still binds its original key", async () => {
        const database = bindDatabase();
        const repository = new MutableKeyRepository();

        await runInTestRequestScope(async () =>
        {
            const owner = await repository.findOrFail(["owner"]);

            Reflect.set(owner.id, "0", "victim");
            repository.remove(owner);
            await database.engine.commit();
            expect(database.engine.isTracked(owner)).toBe(false);
        });

        expect(database.statements().at(-1)?.parameters).toEqual([["owner"]]);
    });
});
