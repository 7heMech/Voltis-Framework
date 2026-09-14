import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * The batch API proven against a real PostgreSQL server: atomic
 * durability and rollback, per-statement results and binds over the
 * wire, the `atomic: false` held-session guarantees (temp tables,
 * partial failure, `create index concurrently`), and the savepoint
 * composition inside a real transaction.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

/** One framework connection over the suite database, shut down in `finally`. */
async function withLiveConnection<ReturnType>(
    applicationName: string,
    work: (connection: DatabaseConnection) => Promise<ReturnType>,
    entryOverrides: Partial<DatabaseConnectionConfig> = {}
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
                primary: harness.connectionConfigEntry({ applicationName, ...entryOverrides }),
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

describe("batch statements against voltis_test", () => {
    describe("the atomic default", () => {
        liveTest("DDL and DML in one atomic batch are durable together, with honest per-statement results — a countless statement reports null, never a fake zero", async () => {
            await withLiveConnection("voltis-live-batch-atomic", async (connection) =>
            {
                const results = await connection.batch([
                    ["create table voltis_live_batch_atomic (id int primary key, label text)"],
                    ["insert into voltis_live_batch_atomic values (1, 'first'), (2, 'second')"],
                    ["select label from voltis_live_batch_atomic order by id"],
                ]);

                expect(results).toHaveLength(3);
                // CREATE TABLE carries no server count — null is the
                // honest shape over the wire.
                expect(results[0]?.affectedCount).toBeNull();
                expect(results[1]?.affectedCount).toBe(2);
                expect(results[2]?.rows).toEqual([{ label: "first" }, { label: "second" }]);
            });

            const survivingRows = await harness.adminExecute("select count(*) as row_count from voltis_live_batch_atomic");
            expect(Number(survivingRows.rows[0]?.["row_count"])).toBe(2);
        });

        liveTest("a failing statement rolls the whole atomic batch back — the created table never existed and the server's 22012 identifies the stop", async () => {
            await withLiveConnection("voltis-live-batch-rollback", async (connection) =>
            {
                let observedFailure: unknown = null;
                try
                {
                    await connection.batch([
                        ["create table voltis_live_batch_rollback (id int)"],
                        ["insert into voltis_live_batch_rollback values (1)"],
                        ["select 1/0 as detonator"],
                    ]);
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(QueryExecutionError);
                expect((observedFailure as QueryExecutionError).sqlState).toBe("22012");
                expect((observedFailure as QueryExecutionError).sql).toContain("1/0");
            });

            const tableLookup = await harness.adminExecute("select to_regclass('public.voltis_live_batch_rollback') as table_oid");
            expect(tableLookup.rows[0]?.["table_oid"]).toBeNull();
        });

        liveTest("both bind styles travel in one list — each statement's own parameters arrive server-side", async () => {
            await harness.adminExecuteRaw("create table voltis_live_batch_binds (label text)");

            await withLiveConnection("voltis-live-batch-binds", async (connection) =>
            {
                const results = await connection.batch([
                    ["insert into voltis_live_batch_binds (label) values ($1)", ["positional-style"]],
                    ["insert into voltis_live_batch_binds (label) values (:label)", { label: "named-style" }],
                ]);

                expect(results[0]?.affectedCount).toBe(1);
                expect(results[1]?.affectedCount).toBe(1);
            });

            const survivingRows = await harness.adminExecute("select label from voltis_live_batch_binds order by label");
            expect(survivingRows.rows).toEqual([{ label: "named-style" }, { label: "positional-style" }]);
        });
    });

    describe("atomic: false — the held-session script path", () => {
        liveTest("a temp-table script shares ONE real session — later statements see the temp table an earlier one created", async () => {
            await withLiveConnection("voltis-live-batch-temp", async (connection) =>
            {
                const results = await connection.batch(
                    [
                        ["create temp table voltis_live_batch_temp (id int)"],
                        ["insert into voltis_live_batch_temp values (1), (2), (3)"],
                        ["select count(*) as temp_rows from voltis_live_batch_temp"],
                    ],
                    { atomic: false }
                );

                // A temp table is session-local: this count existing at
                // all proves every statement rode the same backend.
                expect(results[2]?.rows).toEqual([{ temp_rows: "3" }]);
            });
        });

        liveTest("create index concurrently succeeds non-atomically, while the atomic default gets the server's own 25001 refusal", async () => {
            await harness.adminExecuteRaw("create table voltis_live_batch_cic (id int)");

            await withLiveConnection("voltis-live-batch-cic", async (connection) =>
            {
                await connection.batch(
                    [["create index concurrently voltis_live_batch_cic_idx on voltis_live_batch_cic (id)"]],
                    { atomic: false }
                );

                const indexLookup = await harness.adminExecute(
                    "select indexname from pg_indexes where indexname = $1",
                    ["voltis_live_batch_cic_idx"]
                );
                expect(indexLookup.rows).toEqual([{ indexname: "voltis_live_batch_cic_idx" }]);

                // The same statement atomically: the server itself
                // refuses it inside a transaction block.
                let observedFailure: unknown = null;
                try
                {
                    await connection.batch([
                        ["create index concurrently voltis_live_batch_cic_second_idx on voltis_live_batch_cic (id)"],
                    ]);
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(QueryExecutionError);
                expect((observedFailure as QueryExecutionError).sqlState).toBe("25001");
            });
        });

        liveTest("a non-atomic partial failure stops the list — prior statements stay applied, later ones never ran, and the error names its statement", async () => {
            await harness.adminExecuteRaw("create table voltis_live_batch_partial (label text)");

            await withLiveConnection("voltis-live-batch-partial", async (connection) =>
            {
                let observedFailure: unknown = null;
                try
                {
                    await connection.batch(
                        [
                            ["insert into voltis_live_batch_partial (label) values ($1)", ["applied-before"]],
                            ["select 1/0 as detonator"],
                            ["insert into voltis_live_batch_partial (label) values ($1)", ["never-ran"]],
                        ],
                        { atomic: false }
                    );
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(QueryExecutionError);
                expect((observedFailure as QueryExecutionError).sqlState).toBe("22012");
                expect((observedFailure as QueryExecutionError).sql).toContain("1/0");
            });

            // Non-atomic means exactly this: the pre-failure statement
            // is durable, the post-failure one never happened.
            const survivingRows = await harness.adminExecute("select label from voltis_live_batch_partial");
            expect(survivingRows.rows).toEqual([{ label: "applied-before" }]);
        });
    });

    describe("composition and edges", () => {
        liveTest("trx.batch is a real savepoint scope — a failing batch is discarded whole while the outer transaction commits its own work", async () => {
            await harness.adminExecuteRaw("create table voltis_live_batch_scope (label text)");

            await withLiveConnection("voltis-live-batch-scope", async (connection) =>
            {
                await connection.transaction(async (transaction) =>
                {
                    await transaction.insert("insert into voltis_live_batch_scope (label) values ($1)", ["outer-before"]);

                    let batchFailure: unknown = null;
                    try
                    {
                        await transaction.batch([
                            ["insert into voltis_live_batch_scope (label) values ('batched-then-discarded')"],
                            ["select 1/0 as detonator"],
                        ]);
                    }
                    catch (thrown)
                    {
                        batchFailure = thrown;
                    }

                    expect(batchFailure).toBeInstanceOf(QueryExecutionError);
                    expect((batchFailure as QueryExecutionError).sqlState).toBe("22012");

                    // The savepoint recovery ran — the transaction is
                    // healthy and carries on to commit.
                    await transaction.insert("insert into voltis_live_batch_scope (label) values ($1)", ["outer-after"]);
                });
            });

            const survivingRows = await harness.adminExecute("select label from voltis_live_batch_scope order by label");
            expect(survivingRows.rows).toEqual([{ label: "outer-after" }, { label: "outer-before" }]);
        });

        liveTest("an empty list resolves to an empty result without touching the server", async () => {
            await withLiveConnection("voltis-live-batch-empty", async (connection) =>
            {
                expect(await connection.batch([])).toEqual([]);
                expect(connection.stats().write.createdTotal).toBe(0);
            });
        });
    });
});
