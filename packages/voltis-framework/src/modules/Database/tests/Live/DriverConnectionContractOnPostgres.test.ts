import { afterAll, beforeAll, test } from "bun:test";

import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { runDriverConnectionContract } from "@voltis/modules/Testing/Internal/Database/DriverConnectionContract";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";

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
const harness = new LiveDatabaseHarness();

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

runDriverConnectionContract({
    describeLabel: "DriverConnection contract — PostgresDriver against voltis_test",
    test: liveTest,
    openConnection: async (): Promise<DriverConnection> =>
        harness.openConnection({ applicationName: "voltis-live-contract" }),
    killConnection: async (connection: DriverConnection): Promise<void> =>
    {
        await harness.terminateBackend(await harness.backendPidOf(connection));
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
    parameterEchoStatement: (value) => ({ text: "select $1::text as echoed", parameters: [value] }),
    columnOrderProbe: () => ({
        // The quoted integer-like name is the case object-key
        // enumeration reorders — RowDescription must not.
        statement: { text: "select 1 as \"2024\", 'n' as probe_name", parameters: [] },
        expectedColumnNames: ["2024", "probe_name"],
    }),
});
