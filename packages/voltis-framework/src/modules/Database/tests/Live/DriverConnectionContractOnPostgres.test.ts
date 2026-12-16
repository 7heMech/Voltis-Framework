import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { runDriverConnectionContract } from "#voltis/modules/Testing/Internal/Database/DriverConnectionContract";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";

/**
 * The live half of the fidelity guarantee: the SAME behavioural
 * contract the fake passes in the fast suite, run over the real
 * Postgres driver against voltis_test. Death is induced with a
 * server-side backend termination; the failing statement is a syntax
 * error (a guaranteed QUERY-class failure).
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "driver_contract" });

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

/**
 * Each contract connection's backend pid, read while the connection
 * is IDLE and remembered for its lifetime.
 *
 * Reading it later is not an option: a cursor holds the connection's
 * query queue, so `select pg_backend_pid()` issued while one is open
 * queues behind the suspended portal and never runs — and the cases
 * that kill a connection mid-cursor are exactly the ones that need
 * the pid. The pid is fixed for the session's life, so reading it up
 * front costs nothing and cannot deadlock.
 */
const backendPidsByConnection = new WeakMap<DriverConnection, number>();

runDriverConnectionContract({
    describeLabel: "DriverConnection contract — PostgresDriver against voltis_test",
    test: liveTest,
    openConnection: async (): Promise<DriverConnection> =>
    {
        const connection = await harness.openConnection({ applicationName: "voltis-live-contract" });

        backendPidsByConnection.set(connection, await harness.backendPidOf(connection));

        return connection;
    },
    killConnection: async (connection: DriverConnection): Promise<void> =>
    {
        const backendPid = backendPidsByConnection.get(connection);

        if (backendPid === undefined)
        {
            throw new Error("the contract's connection was opened outside this binding, so its backend pid was never read");
        }

        await harness.terminateBackend(backendPid);
    },
    failingStatement: () => ({ text: "selct contract_probe", parameters: [] }),
    rowReturningProbe: () => ({
        statement: { text: "select 1 as probe_value", parameters: [] },
        expectedFirstRow: { probe_value: 1 },
    }),
    zeroRowStatement: () => ({ text: "select 1 as probe_value where false", parameters: [] }),
    // A temp table dies with its session, and every contract case
    // opens a fresh connection — so the statement is repeatable and
    // leaves nothing behind for the reset to clean.
    countlessStatement: () => ({
        text: "create temp table voltis_live_contract_countless (probe_column int)",
        parameters: [],
    }),
    multiStatementRawSql: () => "select 1; select 2",
    stackedStatementProbe: () => ({ text: "select 1 as probe; select 2 as probe", parameters: [] }),
    trailingSemicolonRowProbe: () => ({
        statement: { text: "select 42 as answer;", parameters: [] },
        expectedFirstRow: { answer: 42 },
    }),
    parameterEchoStatement: (value) => ({ text: "select $1::text as echoed", parameters: [value] }),
    columnOrderProbe: () => ({
        // The quoted integer-like name is the case object-key
        // enumeration reorders — RowDescription must not.
        statement: { text: "select 1 as \"2024\", 'n' as probe_name", parameters: [] },
        expectedColumnNames: ["2024", "probe_name"],
    }),
    cursorProbe: () => ({
        statement: { text: "select probe_value from generate_series(1, 4) as probe_value", parameters: [] },
        batchSize: 2,
        expectedRows: [{ probe_value: 1 }, { probe_value: 2 }, { probe_value: 3 }, { probe_value: 4 }],
        expectedColumnNames: ["probe_value"],
    }),
    failingCursorStatement: () => ({ text: "select probe_value from voltis_live_contract_absent_table", parameters: [] }),
    midStreamFailingCursorProbe: () => ({
        // The division fails at the fifth row, so the first batches
        // land cleanly and the fetch that reaches it is the one the
        // server refuses — a row-level failure no execute() could
        // ever show as anything but an outright rejection.
        statement: {
            text: "select 1 / (5 - probe_value) as probe_value from generate_series(1, 9) as probe_value",
            parameters: [],
        },
        batchSize: 2,
    }),
});

describe("PostgresDriver — the pinned extended protocol on the wire", () => {
    liveTest("stacked text is rejected by the SERVER with SQLSTATE 42601 — and the second statement provably never runs", async () => {
        // The would-be second statement is a CREATE TABLE, so simple-
        // protocol leakage would leave observable evidence. Under the
        // pinned extended protocol the server refuses the whole text
        // at parse time: nothing executes, the table never exists.
        const connection = await harness.openConnection({ applicationName: "voltis-live-protocol" });

        try
        {
            const reason = await connection
                .execute({
                    text: "select 1 as probe; create table voltis_live_protocol_leak (probe_column int)",
                    parameters: [],
                })
                .then(() => null, (thrown: unknown) => thrown);

            expect(reason).toBeInstanceOf(QueryExecutionError);
            expect((reason as QueryExecutionError).sqlState).toBe("42601");
            expect((reason as QueryExecutionError).message).toContain(
                "cannot insert multiple commands into a prepared statement"
            );

            const leakCheck = await connection.execute({
                text: "select to_regclass($1) is null as leak_absent",
                parameters: [`${harness.schemaName}.voltis_live_protocol_leak`],
            });

            expect(leakCheck.rows[0]).toEqual({ leak_absent: true });
        }
        finally
        {
            await connection.close();
        }
    });
});
