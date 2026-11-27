import { afterEach, describe, expect, test } from "bun:test";

import { NoCreationSchemaError } from "@voltis/modules/Database/Errors/NoCreationSchemaError";
import { SearchPathSchemaMissingError } from "@voltis/modules/Database/Errors/SearchPathSchemaMissingError";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import type { TableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeSearchPathCatalogue } from "@voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import type { FakeCatalogueRelation } from "@voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import { TestTableInspections } from "@voltis/modules/Testing/Internal/Database/TestTableInspections";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How a framework module's table name is judged on the search path, and
 * what an install then does. A module's statements name its table without
 * a schema, so they reach the first relation of that name on the path; an
 * install creates in the first schema that exists. Judging only one of the
 * two lets an install create a table that hides another, or refuse with
 * advice that names no schema. Postgres passes over a schema the path names
 * that does not exist, so the first schema the path names is read too: an
 * install that let Postgres pass over it would create its table somewhere
 * the application never asked for. The SQL itself is pinned against
 * Postgres in the live tier; these cases pin how its answers are read.
 */

const REQUIRED_COLUMNS: readonly string[] = ["id", "status"];

const fakeDatabases: FakeDatabase[] = [];

/** What `mail_history` reaches over a fake whose search path is `searchPath`, holding `relations`, with no schema named in `missingSchemas`. */
async function inspectionOver(
    relations: readonly FakeCatalogueRelation[],
    searchPath: readonly string[] = ["public"],
    missingSchemas: readonly string[] = []
): Promise<TableInspection>
{
    ensureTestLoggerBootstrapped();

    const fakeDatabase = FakeDatabase.create();
    const catalogue = new FakeSearchPathCatalogue(relations, searchPath, missingSchemas);

    fakeDatabases.push(fakeDatabase);
    fakeDatabase.answerUnmatchedStatementsWith((statement) => catalogue.answer(statement));

    return await new SearchPathTableInspector(fakeDatabase.manager.connection()).inspect("mail_history", REQUIRED_COLUMNS);
}

function tableIn(schemaName: string, columnNames: readonly string[], relationKind: string = "r"): FakeCatalogueRelation
{
    return {
        schemaName: schemaName,
        tableName: "mail_history",
        relationKind: relationKind,
        columns: columnNames.map((columnName) => ({ name: columnName, type: "text" })),
    };
}

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }
});

describe("SearchPathTableInspector.inspect() — what the name reaches", () =>
{
    test("a name that reaches nothing is absent, with the schema an install would create in", async () =>
    {
        expect(await inspectionOver([], ["app", "public"])).toEqual({ state: "absent", tableName: "mail_history", creationSchema: "app", skippedFirstSchema: null });
    });

    test("a table holding every required column is installed, with its schema, its placement and its columns' types", async () =>
    {
        const inspection = await inspectionOver([tableIn("public", ["id", "status", "tenant_id"])]);

        expect(inspection).toEqual({
            state: "installed",
            tableName: "mail_history",
            creationSchema: "public",
            skippedFirstSchema: null,
            schemaName: "public",
            placement: "in-creation-schema",
            columnTypes: new Map([["id", "text"], ["status", "text"], ["tenant_id", "text"]]),
        });
    });

    test("a table that lacks a required column is mismatched, naming only the columns it lacks", async () =>
    {
        const inspection = await inspectionOver([tableIn("public", ["id", "subject"])]);

        expect(inspection.state).toBe("mismatched");
        expect(inspection.state === "mismatched" ? inspection.missingColumns : null).toEqual(["status"]);
    });

    // Regression: the column rows alone decided whether a table was there,
    // so a table whose every column was dropped read as no table at all, and
    // an install's `create table if not exists` then kept it.
    test("a table whose every column was dropped is mismatched, lacking every required column, not absent", async () =>
    {
        const inspection = await inspectionOver([tableIn("public", [])]);

        expect(inspection.state).toBe("mismatched");
        expect(inspection.state === "mismatched" ? inspection.missingColumns : null).toEqual(REQUIRED_COLUMNS);
    });

    test.each([
        ["v", "view"],
        ["m", "materialized view"],
        ["f", "foreign table"],
        ["S", "sequence"],
        ["i", "index"],
        ["c", "composite type"],
        ["x", "relation"],
    ])("a relation of kind '%s' is not a table, named as a %s, and its columns are never read", async (relationKind, kindName) =>
    {
        const inspection = await inspectionOver([tableIn("public", ["id", "status"], relationKind)]);

        expect(inspection).toEqual({
            state: "not-a-table",
            tableName: "mail_history",
            creationSchema: "public",
            skippedFirstSchema: null,
            schemaName: "public",
            placement: "in-creation-schema",
            relationKind: kindName,
        });
        expect(fakeDatabases[0]?.statements().filter((statement) => statement.text.includes("pg_attribute"))).toEqual([]);
    });

    test("a partitioned table is a table", async () =>
    {
        expect((await inspectionOver([tableIn("public", ["id", "status"], "p")])).state).toBe("installed");
    });

    test("it reads from the write side, since a replica can lag behind an install", async () =>
    {
        await inspectionOver([tableIn("public", ["id", "status"])]);

        expect(fakeDatabases[0]?.statements({ side: ConnectionSide.Read })).toEqual([]);
        expect(fakeDatabases[0]?.statements({ side: ConnectionSide.Write })).toHaveLength(2);
    });
});

describe("SearchPathTableInspector.inspect() — where on the search path", () =>
{
    test("a table in a schema the path reaches after the creation schema is after it", async () =>
    {
        const inspection = await inspectionOver([tableIn("public", ["id"])], ["app", "public"]);

        expect(inspection.state === "mismatched" ? [inspection.schemaName, inspection.placement, inspection.creationSchema] : null)
            .toEqual(["public", "after-creation-schema", "app"]);
    });

    test("of two relations of the name, the one the path reaches first is the one judged", async () =>
    {
        const inspection = await inspectionOver([tableIn("public", ["id", "status"]), tableIn("app", ["id"])], ["app", "public"]);

        expect(inspection.state === "mismatched" ? [inspection.schemaName, inspection.placement] : null).toEqual(["app", "in-creation-schema"]);
    });

    test("with no schema on the path that exists, a name that reaches nothing is absent with no creation schema", async () =>
    {
        expect(await inspectionOver([], [])).toEqual({ state: "absent", tableName: "mail_history", creationSchema: null, skippedFirstSchema: null });
    });
});

describe("SearchPathTableInspector.installStepFor() — what an install does", () =>
{
    test("a name that reaches nothing is created in the creation schema", () =>
    {
        expect(SearchPathTableInspector.installStepFor({ state: "absent", tableName: "mail_history", creationSchema: "app", skippedFirstSchema: null }))
            .toEqual({ step: "create", schemaName: "app" });
    });

    test("a name that reaches nothing, with no schema to create in, is refused with NoCreationSchemaError", () =>
    {
        const refusal = FailureCapture.thrown(
            () => SearchPathTableInspector.installStepFor({ state: "absent", tableName: "mail_history", creationSchema: null, skippedFirstSchema: null }),
            NoCreationSchemaError
        );

        expect(refusal.tableName).toBe("mail_history");
        expect(refusal.message).toContain("no schema the connection's search path names exists");
    });

    test("a table installed in the creation schema is ensured: its statements run again, which change nothing there", () =>
    {
        const installed: TableInspection = {
            state: "installed",
            tableName: "mail_history",
            creationSchema: "app",
            skippedFirstSchema: null,
            schemaName: "app",
            placement: "in-creation-schema",
            columnTypes: new Map(),
        };

        expect(SearchPathTableInspector.installStepFor(installed)).toEqual({ step: "ensure", schemaName: "app" });
    });

    // Regression: an install ran `create table if not exists` whatever it
    // found, so over a table installed in a schema the path reaches later
    // it created an empty table ahead of it, and the module's statements
    // moved to the empty one.
    test("a table installed in another schema is kept, with nothing run, since a new table would hide it", () =>
    {
        const installed: TableInspection = {
            state: "installed",
            tableName: "mail_history",
            creationSchema: "app",
            skippedFirstSchema: null,
            schemaName: "public",
            placement: "after-creation-schema",
            columnTypes: new Map(),
        };

        expect(SearchPathTableInspector.installStepFor(installed)).toEqual({ step: "keep", schemaName: "public" });
    });

    test.each([
        ["in the creation schema", "in-creation-schema" as const],
        ["after it, where a new table would hide it from every statement naming it without a schema", "after-creation-schema" as const],
        ["before it, where a new table would never be reached", "before-creation-schema" as const],
    ])("a table of another shape, or a relation that is not a table, %s, is refused", (_label, placement) =>
    {
        const mismatched = TestTableInspections.mismatched("mail_history", ["status"], { schemaName: "elsewhere", placement: placement, creationSchema: "app" });
        const view = TestTableInspections.notATable("mail_history", "view", { schemaName: "elsewhere", placement: placement, creationSchema: "app" });

        expect(SearchPathTableInspector.installStepFor(mismatched)).toEqual({ step: "refuse", unusable: mismatched });
        expect(SearchPathTableInspector.installStepFor(view)).toEqual({ step: "refuse", unusable: view });
    });
});

describe("SearchPathTableInspector — the first schema the search path names", () =>
{
    test("a first schema that does not exist is the skipped first schema, and the creation schema is the next one that exists", async () =>
    {
        expect(await inspectionOver([], ["app", "public"], ["app"]))
            .toEqual({ state: "absent", tableName: "mail_history", creationSchema: "public", skippedFirstSchema: "app" });
    });

    test("$user passed over is no skipped schema, since most databases have no schema named after the role", async () =>
    {
        expect(await inspectionOver([], ["$user", "public"], ["$user"]))
            .toEqual({ state: "absent", tableName: "mail_history", creationSchema: "public", skippedFirstSchema: null });
    });

    test("a schema behind $user that does not exist is the skipped first schema", async () =>
    {
        expect((await inspectionOver([], ["$user", "app", "public"], ["$user", "app"])).skippedFirstSchema).toBe("app");
    });

    test("a missing schema later on the path than one that exists is no skipped schema: it changes nothing an install does", async () =>
    {
        expect((await inspectionOver([], ["app", "archive"], ["archive"])).skippedFirstSchema).toBeNull();
    });

    test("a first schema whose name needs quotes is read back as the session writes it", async () =>
    {
        expect((await inspectionOver([], ["My \"App\", Schema", "public"], ["My \"App\", Schema"])).skippedFirstSchema)
            .toBe("My \"App\", Schema");
    });

    test.each([
        ["a name that reaches nothing", { state: "absent" as const, tableName: "mail_history", creationSchema: "public", skippedFirstSchema: "app" }],
        ["a table that would otherwise be ensured", {
            state: "installed" as const,
            tableName: "mail_history",
            creationSchema: "public",
            skippedFirstSchema: "app",
            schemaName: "public",
            placement: "in-creation-schema" as const,
            columnTypes: new Map<string, string>(),
        }],
        ["a table of another shape", TestTableInspections.mismatched("mail_history", ["status"], { skippedFirstSchema: "app" })],
    ])("an install over %s, with a skipped first schema, is refused with SearchPathSchemaMissingError naming both schemas", (_label, inspection) =>
    {
        const refusal = FailureCapture.thrown(() => SearchPathTableInspector.installStepFor(inspection), SearchPathSchemaMissingError);

        expect([refusal.tableName, refusal.schemaName, refusal.creationSchema]).toEqual(["mail_history", "app", "public"]);
        expect(refusal.message).toContain("names the schema 'app' first");
        expect(refusal.message).toContain("would create it in 'public' instead");
    });

    test("a skipped first schema with no schema on the path to fall back to is refused as a skipped schema, before the missing creation schema", () =>
    {
        const refusal = FailureCapture.thrown(
            () => SearchPathTableInspector.installStepFor({ state: "absent", tableName: "mail_history", creationSchema: null, skippedFirstSchema: "app" }),
            SearchPathSchemaMissingError
        );

        expect(refusal.creationSchema).toBeNull();
        expect(refusal.message).toContain("there is no schema to create it in");
    });
});
