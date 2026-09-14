import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * Session hygiene proven against a real server: `resetSession()`
 * genuinely wipes what Postgres keeps per session (temp tables,
 * session `SET`s) while a configured `search_path` survives the
 * `DISCARD ALL` it rides on, and the pool's `"auto"` mode delivers a
 * clean session to the next borrower of the SAME physical connection
 * — the exact reuse that used to surface as an intermittent 42P07.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

/** One framework connection with a max-1 pool, so reuse is guaranteed to hit the same physical session. */
async function withSingleSessionConnection<ReturnType>(
    applicationName: string,
    work: (connection: DatabaseConnection) => Promise<ReturnType>,
    configOverrides: Partial<DatabaseConnectionConfig> = {}
): Promise<ReturnType>
{
    const container = createTestServiceContainer();
    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    const manager = new DatabaseManager(
        {
            default: "primary",
            bootCheck: "off",
            connections: {
                primary: harness.connectionConfigEntry({
                    applicationName,
                    ...configOverrides,
                    pool: { max: 1, ...(configOverrides.pool ?? {}) },
                }),
            },
        },
        container,
        "voltis-live-tests",
        new PostgresDriver(),
        makePaginationSettings()
    );

    try
    {
        return await work(manager.connection());
    }
    finally
    {
        await manager.shutdown();
    }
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

describe("session hygiene against voltis_test", () => {
    liveTest("resetSession() wipes a temp table and a session SET on the driver connection — and a configured search_path survives it", async () => {
        const connection = await harness.openConnection({
            applicationName: "voltis-live-hygiene-driver",
            searchPath: ["public"],
        });

        try
        {
            await connection.execute({ text: "create temp table voltis_live_hygiene_scratch (id int)", parameters: [] });
            await connection.execute({ text: "set statement_timeout = '30s'", parameters: [] });

            await connection.resetSession();

            // The temp table is gone from THIS session…
            const tableLookup = await connection.execute({
                text: "select to_regclass('pg_temp.voltis_live_hygiene_scratch') as table_oid",
                parameters: [],
            });
            expect(tableLookup.rows[0]?.["table_oid"]).toBeNull();

            // …the session SET reverted to the default…
            const timeoutSetting = await connection.execute({
                text: "select current_setting('statement_timeout') as timeout_setting",
                parameters: [],
            });
            expect(timeoutSetting.rows[0]?.["timeout_setting"]).toBe("0");

            // …and the post-connect search_path came back after the
            // DISCARD ALL that reverts it — the driver replays it.
            const searchPathSetting = await connection.execute({
                text: "select current_setting('search_path') as path_setting",
                parameters: [],
            });
            expect(searchPathSetting.rows[0]?.["path_setting"]).toBe("public");
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("under auto mode the next borrower of the SAME physical session can re-create the temp table — the 42P07 reuse hazard is gone", async () => {
        await withSingleSessionConnection("voltis-live-hygiene-auto", async (connection) =>
        {
            const firstImportPid = await connection.scalar<number>("select pg_backend_pid()");
            await connection.statement("create temp table voltis_live_import_rows (id int)");

            // The second "import" reuses the same physical connection
            // (max 1) — before release hygiene, this create failed with
            // 42P07 relation "voltis_live_import_rows" already exists.
            const secondImportPid = await connection.scalar<number>("select pg_backend_pid()");
            expect(secondImportPid).toBe(firstImportPid);

            await connection.statement("create temp table voltis_live_import_rows (id int)");
        });
    });

    liveTest("a session-level SET made inside a COMMITTED transaction does not leak to the connection's next borrower", async () => {
        await withSingleSessionConnection("voltis-live-hygiene-trx", async (connection) =>
        {
            await connection.transaction(async (transaction) =>
            {
                // Session-level deliberately (no LOCAL) — it would
                // survive the COMMIT and the release without hygiene.
                await transaction.statement("set statement_timeout = '30s'");
            });

            const timeoutSetting = await connection.scalar<string>("select current_setting('statement_timeout')");
            expect(timeoutSetting).toBe("0");
        });
    });

    liveTest('"off" preserves session state across borrowers — the documented application-owned contract', async () => {
        await withSingleSessionConnection("voltis-live-hygiene-off", async (connection) =>
        {
            await connection.statement("set statement_timeout = '30s'");

            const timeoutSetting = await connection.scalar<string>("select current_setting('statement_timeout')");
            expect(timeoutSetting).toBe("30s");
        }, { pool: { resetSessionOnRelease: "off" } });
    });

    liveTest("under auto mode a SELECT INTO TEMP table is wiped like any other temp table — the same physical session re-runs the import", async () => {
        // Regression: `select … into temp …` resolves to a `select`
        // command, so the original scan never flagged it and the
        // sibling spelling of the 42P07 reuse hazard survived the
        // create-temp-table fix unchanged.
        await withSingleSessionConnection("voltis-live-hygiene-select-into", async (connection) =>
        {
            const firstImportPid = await connection.scalar<number>("select pg_backend_pid()");
            await connection.statement("select 1 as id into temp voltis_live_into_rows");

            const secondImportPid = await connection.scalar<number>("select pg_backend_pid()");
            expect(secondImportPid).toBe(firstImportPid);

            await connection.statement("select 1 as id into temp voltis_live_into_rows");
        });
    });

    liveTest('a user-issued "reset all" cannot destroy the configured search_path for later borrowers — the remover dirties, the replay restores', async () => {
        // Regression: the framework applies `searchPath` as a
        // post-connect session-level SET — not a startup-packet
        // setting — so `RESET ALL` reverts it to the SERVER default.
        // Unflagged, that loss was permanent for the pooled
        // connection: every later borrower resolved unqualified
        // identifiers against the wrong schemas.
        await withSingleSessionConnection("voltis-live-hygiene-reset-all", async (connection) =>
        {
            const configuredPath = await connection.scalar<string>("select current_setting('search_path')");
            expect(configuredPath).toBe("public");

            await connection.statement("reset all");

            // The remover marked the session dirty, so release ran the
            // reset — DISCARD ALL plus the search_path replay — and
            // this borrow of the SAME session sees the configured path
            // again, not the server default.
            const restoredPath = await connection.scalar<string>("select current_setting('search_path')");
            expect(restoredPath).toBe("public");
        }, { searchPath: ["public"] });
    });
});
