import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import {
    keepLiveDatabaseState,
    liveDatabaseTestsEnabled,
} from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";

/**
 * The live tier's foundation file: proves the harness mechanics every
 * other live file will lean on — connectivity through the module's own
 * driver, the runtime database-ownership guard, the schema-level reset
 * (tables AND schemas, catalogue-verified), that `public` comes back
 * usable after a reset, and the keep-flag/self-heal pair: kept state
 * survives `stop()`, and the next `start()` pre-cleans it without
 * failing.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

const TABLE_EXISTS_SQL =
    "select exists(select 1 from information_schema.tables "
    + "where table_schema = 'public' and table_name = $1) as does_exist";
const SCHEMA_EXISTS_SQL =
    "select exists(select 1 from information_schema.schemata "
    + "where schema_name = $1) as does_exist";

async function tableExists(tableName: string): Promise<boolean>
{
    const result = await harness.adminExecute(TABLE_EXISTS_SQL, [tableName]);

    return result.rows[0]?.["does_exist"] === true;
}

async function schemaExists(schemaName: string): Promise<boolean>
{
    const result = await harness.adminExecute(SCHEMA_EXISTS_SQL, [schemaName]);

    return result.rows[0]?.["does_exist"] === true;
}

async function tableExistsVia(connection: DriverConnection, tableName: string): Promise<boolean>
{
    const result = await connection.execute({ text: TABLE_EXISTS_SQL, parameters: [tableName] });

    return result.rows[0]?.["does_exist"] === true;
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () => {
    await harness.stop();
});

describe("LiveDatabaseHarness against voltis_test", () => {
    liveTest("connects through the module's own driver and the server agrees this is the suite-owned database", async () => {
        const identity = await harness.adminExecute(
            "select current_database() as database_name, version() as server_version"
        );

        expect(identity.rows[0]?.["database_name"]).toBe(LiveDatabaseHarness.DATABASE_NAME);
        expect(String(identity.rows[0]?.["server_version"])).toContain("PostgreSQL");
    });

    liveTest("resetDatabase() clears BOTH leftover tables and leftover schemas — catalogue-verified either side", async () => {
        await harness.adminExecuteRaw(
            "create table voltis_live_reset_probe (id serial primary key); "
            + "create schema voltis_live_scratch_schema; "
            + "create table voltis_live_scratch_schema.inner_probe (id serial primary key);"
        );
        expect(await tableExists("voltis_live_reset_probe")).toBe(true);
        expect(await schemaExists("voltis_live_scratch_schema")).toBe(true);

        await harness.resetDatabase();

        expect(await tableExists("voltis_live_reset_probe")).toBe(false);
        expect(await schemaExists("voltis_live_scratch_schema")).toBe(false);
    });

    liveTest("public comes back usable after a reset — the recreated schema accepts DDL and DML from the same role", async () => {
        await harness.resetDatabase();

        await harness.adminExecuteRaw(
            "create table voltis_live_after_reset (label text not null)"
        );
        await harness.adminExecute(
            "insert into voltis_live_after_reset (label) values ($1)",
            ["the schema recreation preserved ownership"]
        );

        const readBack = await harness.adminExecute("select label from voltis_live_after_reset");

        expect(readBack.rows[0]?.["label"]).toBe("the schema recreation preserved ownership");
    });

    liveTest("keep-mode preserves state across stop(), and the next start() self-heals by pre-cleaning it", async () => {
        const savedKeepValue = process.env["VOLTIS_TEST_DATABASE_KEEP"];

        try
        {
            await harness.adminExecuteRaw("create table voltis_live_keepme (id serial primary key)");

            process.env["VOLTIS_TEST_DATABASE_KEEP"] = "true";
            expect(keepLiveDatabaseState()).toBe(true);
            await harness.stop();

            // The harness is stopped, so survival is checked over a
            // fresh independent connection.
            const inspection = await harness.openConnection({ applicationName: "voltis-live-keep-check" });

            try
            {
                expect(await tableExistsVia(inspection, "voltis_live_keepme")).toBe(true);
            }
            finally
            {
                await inspection.close();
            }
        }
        finally
        {
            if (savedKeepValue === undefined)
            {
                delete process.env["VOLTIS_TEST_DATABASE_KEEP"];
            }
            else
            {
                process.env["VOLTIS_TEST_DATABASE_KEEP"] = savedKeepValue;
            }
        }

        // The self-heal: a fresh start() pre-cleans whatever the kept
        // run left behind — a later run can never fail on leftovers.
        await harness.start();
        expect(await tableExists("voltis_live_keepme")).toBe(false);

        // Left deliberately: under `test:database:live:keep` this is
        // the inspectable artefact the run leaves in voltis_test; a
        // normal run's afterAll cleanup removes it.
        await harness.adminExecuteRaw("create table voltis_live_leftover (id serial primary key)");
    });
});
