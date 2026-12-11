import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { NoCreationSchemaError } from "#voltis/modules/Database/Errors/NoCreationSchemaError";
import { SearchPathSchemaMissingError } from "#voltis/modules/Database/Errors/SearchPathSchemaMissingError";
import { SearchPathTableInspector } from "#voltis/modules/Database/Schema/Inspection/SearchPathTableInspector";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The inspector's SQL against Postgres. A framework module's statements
 * name its table without a schema, so they reach the first relation of
 * that name on the search path, and an install creates in the first schema
 * the path names that exists. These cases pin that the inspector reads both
 * as Postgres resolves them: across schemas, past a schema that does not
 * exist, ahead of the session's temporary schema, and for relations that
 * are not tables. Postgres passes over a schema the path names that does
 * not exist, so these cases also pin that the inspector reads the session's
 * search path back as Postgres writes it, quoted names included, and finds
 * a first schema Postgres passed over.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "search_path_tables" });

const TABLE_NAME: string = "voltis_live_mail_history";

const REQUIRED_COLUMNS: readonly string[] = ["id", "status"];

/** A schema the test file creates, which the search path reaches after the test file's own. */
const LATER_SCHEMA: string = harness.extraSchemaName("later");

/** A schema the search path names first, which no case creates. */
const MISSING_SCHEMA: string = harness.extraSchemaName("missing");

/** A schema whose name Postgres writes in quotes on a search path, holding capitals, a quote and a comma. */
const QUOTED_SCHEMA: string = harness.extraSchemaName("My \"App\", x");

/** Runs `work` over a live connection whose search path is `searchPath`, the test file's own by default. */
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

    await harness.resetOwnSchemas();
    await harness.adminExecuteRaw(`create schema "${LATER_SCHEMA}"`);
});

afterAll(async () =>
{
    await harness.stop();
});

describe("SearchPathTableInspector against Postgres — what a name reaches", () =>
{
    liveTest("a name that reaches nothing is absent, with the test file's schema, the first on the path, as the creation schema", async () =>
    {
        const inspection = await withConnection("voltis-live-spti-absent", inspect);

        expect(inspection).toEqual({ state: "absent", tableName: TABLE_NAME, creationSchema: harness.schemaName, skippedFirstSchema: null });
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
            skippedFirstSchema: null,
            schemaName: harness.schemaName,
            placement: "in-creation-schema",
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
            skippedFirstSchema: null,
            schemaName: harness.schemaName,
            placement: "in-creation-schema",
            relationKind: relationKind,
        });
    });
});

describe("SearchPathTableInspector against Postgres — where on the search path", () =>
{
    liveTest("a table in a schema the path reaches after the creation schema is after it, and is what the name reaches", async () =>
    {
        await harness.adminExecuteRaw(`create table "${LATER_SCHEMA}"."${TABLE_NAME}" (id uuid)`);

        const inspection = await withConnection("voltis-live-spti-behind", inspect, [harness.schemaName, LATER_SCHEMA]);

        expect(inspection.state === "mismatched" ? [inspection.schemaName, inspection.placement, inspection.creationSchema] : inspection)
            .toEqual([LATER_SCHEMA, "after-creation-schema", harness.schemaName]);
    });

    liveTest("a first schema on the path that does not exist is passed over by Postgres, so the creation schema is the next that exists, and an install is refused naming the missing schema", async () =>
    {
        const inspection = await withConnection("voltis-live-spti-missing-first", inspect, [MISSING_SCHEMA, LATER_SCHEMA]);

        expect(inspection).toEqual({ state: "absent", tableName: TABLE_NAME, creationSchema: LATER_SCHEMA, skippedFirstSchema: MISSING_SCHEMA });

        const refusal = FailureCapture.thrown(() => SearchPathTableInspector.installStepFor(inspection), SearchPathSchemaMissingError);

        expect([refusal.schemaName, refusal.creationSchema]).toEqual([MISSING_SCHEMA, LATER_SCHEMA]);
    });

    liveTest("a path naming only a schema that does not exist has no creation schema, and an install is refused naming the missing schema", async () =>
    {
        const inspection = await withConnection("voltis-live-spti-only-missing", inspect, [MISSING_SCHEMA]);

        expect(inspection).toEqual({ state: "absent", tableName: TABLE_NAME, creationSchema: null, skippedFirstSchema: MISSING_SCHEMA });
        expect(FailureCapture.thrown(() => SearchPathTableInspector.installStepFor(inspection), SearchPathSchemaMissingError).creationSchema).toBeNull();
    });

    // `$user` names the schema named after the connection's role, which this
    // database does not have, so Postgres passes over it as it does in its
    // own default path, `"$user", public`.
    liveTest("$user passed over is no skipped schema, and a path naming nothing else has no creation schema, so an install is refused with NoCreationSchemaError", async () =>
    {
        const inspection = await withConnection("voltis-live-spti-user-only", inspect, ["$user"]);

        expect(inspection).toEqual({ state: "absent", tableName: TABLE_NAME, creationSchema: null, skippedFirstSchema: null });
        expect(FailureCapture.thrown(() => SearchPathTableInspector.installStepFor(inspection), NoCreationSchemaError).tableName).toBe(TABLE_NAME);
    });

    liveTest("$user ahead of a schema that exists is passed over without a refusal: the install creates in the schema after it", async () =>
    {
        const inspection = await withConnection("voltis-live-spti-user-first", inspect, ["$user", LATER_SCHEMA]);

        expect(SearchPathTableInspector.installStepFor(inspection)).toEqual({ step: "create", schemaName: LATER_SCHEMA });
    });

    liveTest("a first schema whose name Postgres writes in quotes is read back whole: found when it exists, and named as skipped when it does not", async () =>
    {
        const skipped = await withConnection("voltis-live-spti-quoted-missing", inspect, [QUOTED_SCHEMA, LATER_SCHEMA]);

        await harness.adminExecuteRaw(`create schema "${QUOTED_SCHEMA.replaceAll("\"", "\"\"")}"`);

        const found = await withConnection("voltis-live-spti-quoted", inspect, [QUOTED_SCHEMA, LATER_SCHEMA]);

        expect([skipped.skippedFirstSchema, skipped.creationSchema]).toEqual([QUOTED_SCHEMA, LATER_SCHEMA]);
        expect([found.skippedFirstSchema, found.creationSchema]).toEqual([null, QUOTED_SCHEMA]);
    });

    liveTest("a temporary table of the name, which the session's own schema holds and the path reaches before any other, is before the creation schema", async () =>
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
            .toEqual([true, "before-creation-schema"]);
    });
});
