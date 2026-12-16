import { describe, expect, test } from "bun:test";

import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import { FakeSearchPathCatalogue } from "#voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";

/**
 * The fake answers the inspector's two statements as Postgres would, so
 * the fake-backed suites judge tables the way the live tier does. A fake
 * that answered by its own rules would let those suites pass over states
 * Postgres never produces.
 */

function relationStatementFor(tableName: string): CompiledStatement
{
    return { text: "select … from (select to_regclass($1) as relation_id) as lookup …", parameters: [`"${tableName}"`] };
}

function columnsStatementFor(tableName: string): CompiledStatement
{
    return { text: "select attname::text as name … from pg_attribute where attrelid = to_regclass($1) …", parameters: [`"${tableName}"`] };
}

const CATALOGUE = new FakeSearchPathCatalogue([
    { schemaName: "public", tableName: "jobs", columns: [{ name: "id", type: "uuid" }, { name: "queue", type: "text" }] },
    { schemaName: "app", tableName: "jobs", columns: [{ name: "id", type: "bigint" }] },
    { schemaName: "public", tableName: "job_view", relationKind: "v", columns: [] },
], ["app", "public"]);

describe("FakeSearchPathCatalogue", () =>
{
    test("a name reaches the first relation of that name in the search path's order, as to_regclass resolves it", () =>
    {
        expect(CATALOGUE.answer(relationStatementFor("jobs"))?.rows).toEqual([{
            creation_schema: "app",
            found_schema: "app",
            relation_kind: "r",
            found_position: 1,
            creation_position: 1,
            search_path_setting: "app, public",
            usable_schemas: ["app", "public"],
        }]);
        expect(CATALOGUE.answer(columnsStatementFor("jobs"))?.rows).toEqual([{ name: "id", type: "bigint" }]);
    });

    test("a relation later on the path is found at its own position, with its kind", () =>
    {
        expect(CATALOGUE.answer(relationStatementFor("job_view"))?.rows).toEqual([{
            creation_schema: "app",
            found_schema: "public",
            relation_kind: "v",
            found_position: 2,
            creation_position: 1,
            search_path_setting: "app, public",
            usable_schemas: ["app", "public"],
        }]);
    });

    test("a name that reaches nothing answers one row of nulls but the creation schema, and no columns", () =>
    {
        expect(CATALOGUE.answer(relationStatementFor("sessions"))?.rows).toEqual([{
            creation_schema: "app",
            found_schema: null,
            relation_kind: null,
            found_position: null,
            creation_position: 1,
            search_path_setting: "app, public",
            usable_schemas: ["app", "public"],
        }]);
        expect(CATALOGUE.answer(columnsStatementFor("sessions"))?.rows).toEqual([]);
    });

    test("a missing schema is passed over: a relation in the next schema is reached, the next schema is the creation schema, and the setting still names the missing one", () =>
    {
        const catalogue = new FakeSearchPathCatalogue([
            { schemaName: "app", tableName: "jobs", columns: [] },
            { schemaName: "public", tableName: "jobs", columns: [] },
        ], ["$user", "app", "public"], ["$user", "app"]);

        expect(catalogue.answer(relationStatementFor("jobs"))?.rows[0]).toMatchObject({
            creation_schema: "public",
            found_schema: "public",
            found_position: 1,
            search_path_setting: "\"$user\", app, public",
            usable_schemas: ["public"],
        });
    });

    test("a name that is not a plain lowercase name is quoted in the setting, a quote inside it doubled", () =>
    {
        expect(new FakeSearchPathCatalogue([], ["My \"App\"", "public"]).answer(relationStatementFor("jobs"))?.rows[0])
            .toMatchObject({ search_path_setting: "\"My \"\"App\"\"\", public" });
    });

    test("an empty search path has no creation schema", () =>
    {
        expect(new FakeSearchPathCatalogue([], []).answer(relationStatementFor("jobs"))?.rows[0]).toMatchObject({ creation_schema: null, creation_position: null });
    });

    test("a quoted name holding a doubled quote is read as the name it quotes", () =>
    {
        const catalogue = new FakeSearchPathCatalogue([{ schemaName: "public", tableName: "odd\"name", columns: [] }]);

        expect(catalogue.answer(relationStatementFor("odd\"\"name"))?.rows[0]).toMatchObject({ found_schema: "public" });
    });

    test("withTable() holds one public table of text columns, or nothing when it names no column", () =>
    {
        expect(FakeSearchPathCatalogue.withTable("mail_history", ["id"]).answer(columnsStatementFor("mail_history"))?.rows)
            .toEqual([{ name: "id", type: "text" }]);
        expect(FakeSearchPathCatalogue.withTable("mail_history", []).answer(relationStatementFor("mail_history"))?.rows[0])
            .toMatchObject({ found_schema: null });
    });

    test("any other statement is left to the next answer", () =>
    {
        expect(CATALOGUE.answer({ text: "delete from \"jobs\" where id = $1", parameters: [1] })).toBeNull();
    });
});
