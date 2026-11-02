import { afterEach, expect, test } from "bun:test";

import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

const rows = table("scalar_key_rows", { id: jsonb<string | number | boolean>().primaryKey(), body: text() });

class ScalarKeyRepository extends TableRepository<typeof rows>
{
    protected readonly table = rows;
}

const boundDatabases: FakeOrmDatabase[] = [];

afterEach(async () => {
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

test.each([1, true])("changing JSON key %p to its text is refused before SQL, and restoring it permits a safe save", async (originalKey) => {
    const database = FakeOrmDatabase.bind().hold("scalar_key_rows", [{ id: originalKey, body: "original" }]);
    const repository = new ScalarKeyRepository();

    boundDatabases.push(database);

    await runInTestRequestScope(async () =>
    {
        // Read without a key predicate: this case tests the pre-SQL
        // commit guard; PostgreSQL key equality is covered live.
        const [row] = await repository.all();

        expect(row).toBeDefined();
        row!.id = String(originalKey);
        row!.body = "edited";
        repository.stage(row!);

        const statementCount = database.statements().length;
        const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), ImmutableColumnChangedError);

        expect([refusal.tableName, refusal.columnName, refusal.columnKind]).toEqual(["scalar_key_rows", "id", "primary-key"]);
        expect(database.statements()).toHaveLength(statementCount);
        row!.id = originalKey;
        await database.engine.commit();
        expect(database.statements().at(-1)?.parameters).toEqual(["edited", JSON.stringify(originalKey)]);
    });
});
