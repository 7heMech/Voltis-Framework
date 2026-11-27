import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { NoCreationSchemaError } from "@voltis/modules/Database/Errors/NoCreationSchemaError";
import { SearchPathTableInspector } from "@voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { withLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The inspector's SQL against Postgres. A framework module's statements
 * name its table without a schema, so they reach the first relation of
 * that name on the search path, and an install creates in the first schema
 * the path names that exists. These cases pin that the inspector reads both
 * as Postgres resolves them: across schemas, past a schema that does not
 * exist, ahead of the session's temporary schema, and for relations that
 * are not tables.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "search_path_tables" });

const TABLE_NAME: string = "voltis_live_mail_history";

const REQUIRED_COLUMNS: readonly string[] = ["id", "status"];

/** A schema the file creates, which the search path reaches after the file's own. */
const LATER_SCHEMA: string = harness.extraSchemaName("later");

/** A schema the search path names first, which no case creates. */
const MISSING_SCHEMA: string = harness.extraSchemaName("missing");

/** Runs `work` over a live connection whose search path is `searchPath`, the file's own by default. */
async function withConnection<ReturnType>(
    applicationName: string,
    work: (connection: DatabaseConnection) => Promise<ReturnType>,
    searchPath: readonly string[] | null = null
): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        {
            applicationName: applicationName,
            withEncryption: false,
            ...(searchPath === null ? {} : { connectionOverrides: { searchPath: searchPath } }),
        },
        async (connection) => await work(connection)
    );
}

async function inspect(connection: DatabaseConnection): Promise<Awaited<ReturnType<SearchPathTableInspector["inspect"]>>>
{
    return await new SearchPathTableInspector(connection).inspect(TABLE_NAME, REQUIRED_COLUMNS);
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    ensureTestLoggerBootstrapped();
    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetFileSchemas();
    await harness.adminExecuteRaw(`create schema "${LATER_SCHEMA}"`);
});

afterAll(async () =>
{
    await harness.stop();
});

describe("SearchPathTableInspector against Postgres — what a name reaches", () =>
{
    liveTest("a name that reaches nothing is absent, with the file's schema, the first on the path, as the creation schema", async () =>
    {
        const inspection = await withConnection("voltis-live-spti-absent", inspect);

        expect(inspection).toEqual({ state: "absent", tableName: TABLE_NAME, creationSchema: harness.schemaName });
    });

    // Postgres keeps a dropped column's row in the catalogue, renamed
    // `........pg.dropped.N........`, so the column types must leave it out.
    liveTest("a table holding every required column is installed in the creation schema, with each column's type as Postgres writes it, and none it dropped", async () =>
    {
        await harness.adminExecuteRaw(`create table ${harness.qualifiedName(TABLE_NAME)} (id uuid primary key, retired text, status text, recorded_at timestamptz(3))`);
        await harness.adminExecuteRaw(`alter table ${harness.qualifiedName(TABLE_NAME)} drop column retired`);

        const inspection = await withConnection("voltis-live-spti-installed", inspect);

        expect(inspection).toEqual({
            state: "installed",
            tableName: TABLE_NAME,
            creationSchema: harness.schemaName,
            schemaName: harness.schemaName,
            placement: "creation-schema",
            columnTypes: new Map([["id", "uuid"], ["status", "text"], ["recorded_at", "timestamp(3) with time zone"]]),
        });
    });

    // Regression: the column rows alone decided whether a table was there,
    // and a dropped column's row is kept with `attisdropped` set, so a table
    // whose every column was dropped read as no table at all.
    liveTest("a table whose every column was dropped is mismatched, lacking every required column", async () =>
    {
        await harness.adminExecuteRaw(`create table ${harness.qualifiedName(TABLE_NAME)} (id uuid, status text)`);
        await harness.adminExecuteRaw(`alter table ${harness.qualifiedName(TABLE_NAME)} drop column id, drop column status`);

        const inspection = await withConnection("voltis-live-spti-all-dropped", inspect);

        expect(inspection.state === "mismatched" ? [inspection.schemaName, inspection.missingColumns] : inspection)
            .toEqual([harness.schemaName, REQUIRED_COLUMNS]);
    });

    liveTest.each([
        ["a view", `create view {name} as select 1 as id, 'x'::text as status`, "view"],
        ["a materialized view", `create materialized view {name} as select 1 as id, 'x'::text as status`, "materialized view"],
        ["a sequence", "create sequence {name}", "sequence"],
    ])("%s of the name is not a table, named by its kind", async (_label, createStatement, relationKind) =>
    {
        await harness.adminExecuteRaw(createStatement.replace("{name}", harness.qualifiedName(TABLE_NAME)));

        const inspection = await withConnection("voltis-live-spti-not-table", inspect);

        expect(inspection).toEqual({
            state: "not-a-table",
            tableName: TABLE_NAME,
            creationSchema: harness.schemaName,
            schemaName: harness.schemaName,
            placement: "creation-schema",
            relationKind: relationKind,
        });
    });
});

describe("SearchPathTableInspector against Postgres — where on the search path", () =>
{
    liveTest("a table in a schema the path reaches after the creation schema is behind it, and is what the name reaches", async () =>
    {
        await harness.adminExecuteRaw(`create table "${LATER_SCHEMA}"."${TABLE_NAME}" (id uuid)`);

        const inspection = await withConnection("voltis-live-spti-behind", inspect, [harness.schemaName, LATER_SCHEMA]);

        expect(inspection.state === "mismatched" ? [inspection.schemaName, inspection.placement, inspection.creationSchema] : inspection)
            .toEqual([LATER_SCHEMA, "behind-creation-schema", harness.schemaName]);
    });

    liveTest("a first schema on the path that does not exist is passed over: the creation schema is the first that exists", async () =>
    {
        const inspection = await withConnection("voltis-live-spti-missing-first", inspect, [MISSING_SCHEMA, LATER_SCHEMA]);

        expect(inspection).toEqual({ state: "absent", tableName: TABLE_NAME, creationSchema: LATER_SCHEMA });
    });

    liveTest("a path naming no schema that exists has no creation schema, and an install of a name that reaches nothing is refused with NoCreationSchemaError", async () =>
    {
        const inspection = await withConnection("voltis-live-spti-no-schema", inspect, [MISSING_SCHEMA]);

        expect(inspection).toEqual({ state: "absent", tableName: TABLE_NAME, creationSchema: null });
        expect(FailureCapture.thrown(() => SearchPathTableInspector.installStepFor(inspection), NoCreationSchemaError).tableName).toBe(TABLE_NAME);
    });

    liveTest("a temporary table of the name, which the session's own schema holds and the path reaches before any other, is ahead of the creation schema", async () =>
    {
        await harness.adminExecuteRaw(`create table ${harness.qualifiedName(TABLE_NAME)} (id uuid, status text)`);

        const inspection = await withConnection("voltis-live-spti-temporary", async (connection) =>
            await connection.transaction(async (transaction) =>
            {
                await transaction.unsafeRaw(`create temporary table "${TABLE_NAME}" (id uuid) on commit drop`);

                return await inspect(connection);
            })
        );

        expect(inspection.state === "mismatched" ? [inspection.schemaName.startsWith("pg_temp_"), inspection.placement] : inspection)
            .toEqual([true, "ahead-of-creation-schema"]);
    });
});
