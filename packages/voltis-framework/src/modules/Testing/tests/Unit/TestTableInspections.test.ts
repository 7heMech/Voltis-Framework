import { describe, expect, test } from "bun:test";

import { TestTableInspections } from "#voltis/modules/Testing/Internal/Database/TestTableInspections";

/**
 * The inspections a case builds a refusal from, without a database. Each
 * must hold what `SearchPathTableInspector` returns for the same state, so
 * a refusal built from one reads as the inspector's would.
 */
describe("TestTableInspections", () =>
{
    test("mismatched() is a table in public, the schema an install creates in, lacking the columns named", () =>
    {
        expect(TestTableInspections.mismatched("jobs", ["queue"])).toEqual({
            state: "mismatched",
            tableName: "jobs",
            creationSchema: "public",
            skippedFirstSchema: null,
            schemaName: "public",
            placement: "in-creation-schema",
            missingColumns: ["queue"],
            columnTypes: new Map([["id", "text"]]),
        });
    });

    test("notATable() is a relation of the kind named, in public", () =>
    {
        expect(TestTableInspections.notATable("jobs", "view")).toEqual({
            state: "not-a-table",
            tableName: "jobs",
            creationSchema: "public",
            skippedFirstSchema: null,
            schemaName: "public",
            placement: "in-creation-schema",
            relationKind: "view",
        });
    });

    test("each takes its schema, its placement, the creation schema and a skipped first schema, a null creation schema among them", () =>
    {
        expect(TestTableInspections.notATable("jobs", "view", { schemaName: "pg_temp_3", placement: "before-creation-schema", creationSchema: null }))
            .toMatchObject({ schemaName: "pg_temp_3", placement: "before-creation-schema", creationSchema: null });
        expect(TestTableInspections.notATable("jobs", "view", { skippedFirstSchema: "app" })).toMatchObject({ skippedFirstSchema: "app" });
        expect(TestTableInspections.mismatched("jobs", [], { columnTypes: new Map([["user_id", "uuid"]]) }))
            .toMatchObject({ columnTypes: new Map([["user_id", "uuid"]]) });
    });
});
