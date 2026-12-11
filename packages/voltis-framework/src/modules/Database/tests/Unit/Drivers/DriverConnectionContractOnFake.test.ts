import { describe, expect, test } from "bun:test";

import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { FakeDriver } from "#voltis/modules/Testing/Internal/Database/FakeDriver";
import { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { SslMode } from "#voltis/modules/Database/Types/SslMode";
import { runDriverConnectionContract } from "#voltis/modules/Testing/Internal/Database/DriverConnectionContract";
import type { ConnectionTargetResolution } from "#voltis/modules/Database/Types/ConnectionTargetResolution";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";

const ROW_PROBE_TEXT = "select the contract row probe";
const ZERO_ROW_TEXT = "select the contract zero-row probe";
const COUNTLESS_TEXT = "run the contract countless probe";
const FAILING_TEXT = "run the contract failing probe";
const PARAMETER_ECHO_TEXT = "select the contract parameter echo";
const COLUMN_ORDER_TEXT = "select the contract column-order probe";
const TRAILING_SEMICOLON_TEXT = "select the contract trailing-semicolon probe;";
const CURSOR_TEXT = "select the contract cursor probe";
const FAILING_CURSOR_TEXT = "select the contract failing cursor probe";
const MID_STREAM_FAILING_CURSOR_TEXT = "select the contract mid-stream failing cursor probe";

const CURSOR_ROWS = [
    { probe_value: 1 },
    { probe_value: 2 },
    { probe_value: 3 },
    { probe_value: 4 },
];

function scriptedContractConnection(): FakeDriverConnection
{
    return new FakeDriverConnection()
        .scriptParameterEchoFor(PARAMETER_ECHO_TEXT)
        // Explicit columnNames — the integer-like name is exactly what
        // key-derivation would reorder, which is the probe's point.
        .scriptResultFor(COLUMN_ORDER_TEXT, {
            rows: [{ "2024": 1, probe_name: "n" }],
            affectedCount: 1,
            columnNames: ["2024", "probe_name"],
        })
        .scriptResultFor(CURSOR_TEXT, { rows: CURSOR_ROWS, affectedCount: 4 })
        .scriptFailureFor(
            FAILING_CURSOR_TEXT,
            new QueryExecutionError("scripted cursor probe failure", {
                sqlState: null,
                sql: FAILING_CURSOR_TEXT,
                parameterCount: 0,
            })
        )
        .scriptCursorFailureAfterRowsFor(
            MID_STREAM_FAILING_CURSOR_TEXT,
            { rows: CURSOR_ROWS, affectedCount: 4 },
            2,
            new QueryExecutionError("scripted mid-stream cursor failure", {
                sqlState: null,
                sql: MID_STREAM_FAILING_CURSOR_TEXT,
                parameterCount: 0,
            })
        )
        .scriptResultFor(ROW_PROBE_TEXT, { rows: [{ probe_value: 1 }], affectedCount: 1 })
        .scriptResultFor("trailing-semicolon probe", { rows: [{ probe_value: 7 }], affectedCount: 1 })
        .scriptResultFor(ZERO_ROW_TEXT, { rows: [], affectedCount: 0 })
        .scriptResultFor(COUNTLESS_TEXT, { rows: [], affectedCount: null })
        .scriptFailureFor(
            FAILING_TEXT,
            new QueryExecutionError("scripted probe failure", {
                sqlState: null,
                sql: FAILING_TEXT,
                parameterCount: 0,
            })
        );
}

function baseResolution(): ConnectionTargetResolution
{
    return {
        connectionName: "primary",
        side: "write",
        configuration: {},
        fallbackApplicationName: "fallback-app",
    };
}

// The fidelity guarantee: the fake passes the SAME behavioural
// contract the live tier runs over the real Postgres driver, so
// every fake-based suite above the driver layer rests on proven
// semantics rather than assumed ones.
runDriverConnectionContract({
    describeLabel: "DriverConnection contract — FakeDriverConnection",
    test,
    openConnection: async (): Promise<DriverConnection> => scriptedContractConnection(),
    killConnection: async (connection: DriverConnection): Promise<void> =>
    {
        (connection as FakeDriverConnection).simulateDeath();
    },
    failingStatement: () => ({ text: FAILING_TEXT, parameters: [] }),
    rowReturningProbe: () => ({
        statement: { text: ROW_PROBE_TEXT, parameters: [] },
        expectedFirstRow: { probe_value: 1 },
    }),
    zeroRowStatement: () => ({ text: ZERO_ROW_TEXT, parameters: [] }),
    countlessStatement: () => ({ text: COUNTLESS_TEXT, parameters: [] }),
    multiStatementRawSql: () => "select 1; select 2",
    stackedStatementProbe: () => ({ text: "select 1 as probe; select 2 as probe", parameters: [] }),
    trailingSemicolonRowProbe: () => ({
        statement: { text: TRAILING_SEMICOLON_TEXT, parameters: [] },
        expectedFirstRow: { probe_value: 7 },
    }),
    parameterEchoStatement: (value) => ({ text: PARAMETER_ECHO_TEXT, parameters: [value] }),
    columnOrderProbe: () => ({
        statement: { text: COLUMN_ORDER_TEXT, parameters: [] },
        expectedColumnNames: ["2024", "probe_name"],
    }),
    cursorProbe: () => ({
        statement: { text: CURSOR_TEXT, parameters: [] },
        batchSize: 2,
        expectedRows: CURSOR_ROWS,
        expectedColumnNames: ["probe_value"],
    }),
    failingCursorStatement: () => ({ text: FAILING_CURSOR_TEXT, parameters: [] }),
    midStreamFailingCursorProbe: () => ({
        statement: { text: MID_STREAM_FAILING_CURSOR_TEXT, parameters: [] },
        batchSize: 2,
    }),
});

describe("FakeDriverConnection — scripting and recording", () => {
    describe("the single-statement guard mirrors the server", () => {
        test("stacked text rejects with the SERVER's exact shape — SQLSTATE 42601 and pg's own message", async () => {
            // The contract case pins only the error class (SQLSTATEs
            // are not contract material); this fake-side pin keeps the
            // mirrored shape aligned with what real Postgres sends.
            const connection = new FakeDriverConnection();

            const reason = await connection
                .execute({ text: "select 1; select 2", parameters: [] })
                .then(() => null, (thrown: unknown) => thrown);

            expect(reason).toBeInstanceOf(QueryExecutionError);
            expect((reason as QueryExecutionError).sqlState).toBe("42601");
            expect((reason as QueryExecutionError).message).toContain(
                "cannot insert multiple commands into a prepared statement"
            );
        });

        test("the guard fires BEFORE script matching — a scripted result for stacked text cannot override fidelity", async () => {
            // On real Postgres no scripting layer exists to soften the
            // server's rejection, so the fake must refuse first too.
            const connection = new FakeDriverConnection()
                .scriptResultFor("select 1; select 2", { rows: [{ smuggled: true }], affectedCount: 1 });

            await expect(connection.execute({ text: "select 1; select 2", parameters: [] }))
                .rejects.toBeInstanceOf(QueryExecutionError);
        });
    });

    describe("statement scripting", () => {
        test("rules match by text fragment and the first scripted match wins", async () => {
            const connection = new FakeDriverConnection()
                .scriptResultFor("from users", { rows: [{ source: "first rule" }], affectedCount: 1 })
                .scriptResultFor("users", { rows: [{ source: "second rule" }], affectedCount: 1 });

            const result = await connection.execute({ text: "select * from users", parameters: [] });

            expect(result.rows[0]).toEqual({ source: "first rule" });
        });

        test("an unscripted statement resolves the default result — empty rows, count unreported", async () => {
            const connection = new FakeDriverConnection();

            const result = await connection.execute({ text: "select anything", parameters: [] });

            expect(result).toEqual({ rows: [], affectedCount: null, columnNames: [] });
        });

        test("the default result is replaceable", async () => {
            const connection = new FakeDriverConnection()
                .scriptDefaultResult({ rows: [{ fallback: true }], affectedCount: 1 });

            const result = await connection.execute({ text: "select anything", parameters: [] });

            expect(result.rows[0]).toEqual({ fallback: true });
        });

        test("a fallback answers what no rule matches, and a rule beats it whichever was scripted first", async () => {
            const fallbackScriptedFirst = new FakeDriverConnection()
                .scriptFallbackResult(() => ({ rows: [{ source: "fallback" }], affectedCount: 1 }))
                .scriptResultFor("from users", { rows: [{ source: "rule" }], affectedCount: 1 });
            const ruleScriptedFirst = new FakeDriverConnection()
                .scriptResultFor("from users", { rows: [{ source: "rule" }], affectedCount: 1 })
                .scriptFallbackResult(() => ({ rows: [{ source: "fallback" }], affectedCount: 1 }));

            for (const connection of [fallbackScriptedFirst, ruleScriptedFirst])
            {
                expect((await connection.execute({ text: "select * from users", parameters: [] })).rows).toEqual([{ source: "rule" }]);
                expect((await connection.execute({ text: "select * from teams", parameters: [] })).rows).toEqual([{ source: "fallback" }]);
            }
        });

        test("the fallback is computed from each statement, and its null leaves the statement to the default result", async () => {
            const connection = new FakeDriverConnection()
                .scriptDefaultResult({ rows: [{ source: "default" }], affectedCount: 1 })
                .scriptFallbackResult((statement) =>
                    (statement.parameters.length > 0 ? { rows: [{ echoed: statement.parameters[0] }], affectedCount: 1 } : null));

            expect((await connection.execute({ text: "select $1", parameters: ["bound"] })).rows).toEqual([{ echoed: "bound" }]);
            expect((await connection.execute({ text: "select nothing bound", parameters: [] })).rows).toEqual([{ source: "default" }]);
        });

        test("a fallback that throws rejects the statement with that error", async () => {
            const fallbackFailure = new Error("the fallback refused");
            const connection = new FakeDriverConnection().scriptFallbackResult(() =>
            {
                throw fallbackFailure;
            });

            await expect(connection.execute({ text: "select anything", parameters: [] })).rejects.toBe(fallbackFailure);
        });

        test("a cursor serves the fallback's rows when no rule matches", async () => {
            const connection = new FakeDriverConnection()
                .scriptFallbackResult(() => ({ rows: [{ probe_value: 1 }, { probe_value: 2 }], affectedCount: 2 }));

            const cursor = await connection.openCursor({ text: "select the fallback's rows", parameters: [] }, 10);

            expect((await cursor.read()).rows).toEqual([{ probe_value: 1 }, { probe_value: 2 }]);
        });

        test("scripting a second fallback replaces the first", async () => {
            const connection = new FakeDriverConnection()
                .scriptFallbackResult(() => ({ rows: [{ source: "first" }], affectedCount: 1 }))
                .scriptFallbackResult(() => ({ rows: [{ source: "second" }], affectedCount: 1 }));

            expect((await connection.execute({ text: "select anything", parameters: [] })).rows).toEqual([{ source: "second" }]);
        });

        test("a scripted failure rejects with the exact error instance", async () => {
            const scriptedError = new QueryExecutionError("boom", { sqlState: null, sql: "x", parameterCount: 0 });
            const connection = new FakeDriverConnection().scriptFailureFor("explode", scriptedError);

            await expect(connection.execute({ text: "explode now", parameters: [] })).rejects.toBe(scriptedError);
        });

        test("executeRaw honours failure rules but never result rules — its surface resolves void", async () => {
            const rawFailure = new Error("raw boom");
            const connection = new FakeDriverConnection()
                .scriptResultFor("harmless", { rows: [{ ignored: true }], affectedCount: 1 })
                .scriptFailureFor("explode", rawFailure);

            await expect(connection.executeRaw("harmless statement")).resolves.toBeUndefined();
            await expect(connection.executeRaw("explode now")).rejects.toBe(rawFailure);
        });

        test("a scripted ping failure rejects with the instance until null restores success", async () => {
            const pingError = new Error("validation probe failed");
            const connection = new FakeDriverConnection().scriptPingFailure(pingError);

            await expect(connection.ping()).rejects.toBe(pingError);

            connection.scriptPingFailure(null);

            await expect(connection.ping()).resolves.toBeUndefined();
        });

        test("a scripted close failure rejects with the instance, counts the attempt — and the connection is CLOSED regardless", async () => {
            // Fidelity: pg's Client.end() flags the client not-queryable
            // synchronously at entry, so once close() has been called
            // every later query rejects whether the close promise
            // settled or rejected. The fake used to stay queryable after
            // a failed close — a state the real driver never has, which
            // suites could silently come to depend on.
            const closeError = new Error("teardown refused");
            const connection = new FakeDriverConnection().scriptCloseFailure(closeError);

            await expect(connection.close()).rejects.toBe(closeError);
            expect(connection.closeCount).toBe(1);

            const afterFailedClose = await connection.execute({ text: "select 1", parameters: [] }).then(
                () => "resolved" as const,
                (rejection: unknown) => rejection
            );
            expect(afterFailedClose).toBeInstanceOf(ConnectionLostError);
            expect((afterFailedClose as ConnectionLostError).message).toContain("closed and is not queryable");
        });
    });

    describe("attempt-based recording", () => {
        test("executed statements are recorded in call order, by identity", async () => {
            const connection = new FakeDriverConnection();
            const firstStatement = { text: "select 1", parameters: [] };
            const secondStatement = { text: "select 2", parameters: [] };

            await connection.execute(firstStatement);
            await connection.execute(secondStatement);

            expect(connection.executedStatements).toEqual([firstStatement, secondStatement]);
            expect(connection.executedStatements[0]).toBe(firstStatement);
        });

        test("raw texts and pings are counted, and attempts against a dead connection still record", async () => {
            const connection = new FakeDriverConnection();

            await connection.executeRaw("select raw");
            await connection.ping();
            connection.simulateDeath();

            await expect(connection.ping()).rejects.toBeInstanceOf(ConnectionLostError);
            await expect(connection.execute({ text: "after death", parameters: [] })).rejects.toBeInstanceOf(
                ConnectionLostError
            );

            expect(connection.executedRawTexts).toEqual(["select raw"]);
            expect(connection.pingCount).toBe(2);
            expect(connection.executedStatements.map((statement) => statement.text)).toEqual(["after death"]);
        });

        test("closeCount counts every close call — the idempotence pin rides on it", async () => {
            const connection = new FakeDriverConnection();

            await connection.close();
            await connection.close();

            expect(connection.closeCount).toBe(2);
        });
    });

    describe("death semantics beyond the shared contract", () => {
        test("simulateDeath twice announces once — the second call is ignored, the first error stands", () => {
            const firstDeath = new ConnectionLostError("fake target", "first announcement");
            const secondDeath = new ConnectionLostError("fake target", "second announcement");
            const connection = new FakeDriverConnection();
            const heardErrors: unknown[] = [];

            connection.onDeath((error) =>
            {
                heardErrors.push(error);
            });

            connection.simulateDeath(firstDeath);
            connection.simulateDeath(secondDeath);

            expect(heardErrors).toEqual([firstDeath]);
            expect(connection.announcedDeathError).toBe(firstDeath);
        });

        test("post-death rejections are fresh errors carrying the announced death as cause", async () => {
            const announcedDeath = new ConnectionLostError("fake target", "killed for the test");
            const connection = new FakeDriverConnection();

            connection.simulateDeath(announcedDeath);

            const reason = await connection.execute({ text: "select 1", parameters: [] }).then(
                () => null,
                (thrown: unknown) => thrown
            );

            expect(reason).toBeInstanceOf(ConnectionLostError);
            expect(reason).not.toBe(announcedDeath);
            expect((reason as ConnectionLostError).cause).toBe(announcedDeath);
        });
    });

    describe("isEncrypted()", () => {
        test("defaults to false — the plaintext posture of the dev tier", () => {
            expect(new FakeDriverConnection().isEncrypted()).toBe(false);
        });

        test("the encrypted option turns it true — the fake owns the TLS-link path no plaintext server can exercise", () => {
            expect(new FakeDriverConnection({ encrypted: true }).isEncrypted()).toBe(true);
        });
    });

    describe("execute latency", () => {
        test("a configured latency delays settlement measurably — the slow-query lever", async () => {
            const connection = new FakeDriverConnection({ executeLatencyMs: 8 });
            const startedAt = performance.now();

            await connection.execute({ text: "select slowly", parameters: [] });

            expect(performance.now() - startedAt).toBeGreaterThanOrEqual(7);
        });
    });
});

describe("FakeDriver — resolution mapping and connect modes", () => {
    describe("resolveTarget()", () => {
        test("maps configured fields straight onto the target and records the resolution", () => {
            const driver = new FakeDriver();
            const resolution: ConnectionTargetResolution = {
                connectionName: "analytics",
                side: "read",
                configuration: {
                    host: "replica.internal",
                    port: 6543,
                    database: "reports",
                    username: "reader",
                    password: "secret",
                    applicationName: "report-runner",
                    searchPath: ["app"],
                    statementTimeoutMs: 2_500,
                },
                fallbackApplicationName: "fallback-app",
            };

            const target = driver.resolveTarget(resolution);

            expect(target).toEqual({
                connectionName: "analytics",
                side: "read",
                host: "replica.internal",
                port: 6543,
                database: "reports",
                username: "reader",
                password: "secret",
                ssl: null,
                applicationName: "report-runner",
                searchPath: ["app"],
                statementTimeoutMs: 2_500,
                connectTimeoutMs: null,
            });
            expect(driver.recordedResolutions).toEqual([resolution]);
        });

        test("omitted fields fall back to fake defaults, with the fallback application name applied", () => {
            const target = new FakeDriver().resolveTarget(baseResolution());

            expect(target.host).toBe("fake-host");
            expect(target.port).toBe(5432);
            expect(target.database).toBe("fake_database");
            expect(target.username).toBe("fake_user");
            expect(target.password).toBe(null);
            expect(target.applicationName).toBe("fallback-app");
        });

        test("plaintext ssl shorthands normalise to null; a real ssl block passes through", () => {
            const driver = new FakeDriver();

            const offByFalse = driver.resolveTarget({ ...baseResolution(), configuration: { ssl: false } });
            const offByMode = driver.resolveTarget({
                ...baseResolution(),
                configuration: { ssl: { mode: SslMode.Disable } },
            });
            const requireOn = driver.resolveTarget({
                ...baseResolution(),
                configuration: { ssl: { mode: SslMode.Require } },
            });

            expect(offByFalse.ssl).toBe(null);
            expect(offByMode.ssl).toBe(null);
            expect(requireOn.ssl).toEqual({ mode: SslMode.Require });
        });
    });

    describe("connect() — immediate mode", () => {
        test("resolves a fake connection, tracks it, and applies the per-connection configuration hook", async () => {
            const configuredTargets: string[] = [];
            const driver = new FakeDriver({
                configureNewConnection: (connection, target) =>
                {
                    configuredTargets.push(target.host);
                    connection.scriptResultFor("configured probe", { rows: [{ ready: true }], affectedCount: 1 });
                },
            });

            const connection = await driver.connect(driver.resolveTarget(baseResolution()));
            const result = await connection.execute({ text: "run the configured probe", parameters: [] });

            expect(result.rows[0]).toEqual({ ready: true });
            expect(driver.openedConnections).toHaveLength(1);
            expect(driver.openedConnections[0]).toBe(connection as FakeDriverConnection);
            expect(configuredTargets).toEqual(["fake-host"]);
        });
    });

    describe("connect() — scripted failure mode", () => {
        test("rejects with the exact scripted error until null restores success", async () => {
            const connectError = new Error("the fake server is unreachable");
            const driver = new FakeDriver().scriptConnectFailure(connectError);
            const target = driver.resolveTarget(baseResolution());

            await expect(driver.connect(target)).rejects.toBe(connectError);

            driver.scriptConnectFailure(null);

            await expect(driver.connect(target)).resolves.toBeInstanceOf(FakeDriverConnection);
        });
    });

    describe("connect() — deferred mode", () => {
        test("holds every connect unsettled until the test resolves it with a fresh tracked connection", async () => {
            const driver = new FakeDriver().deferConnects();
            const target = driver.resolveTarget(baseResolution());

            const pendingConnect = driver.connect(target);
            const settledMarker = await Promise.race([
                pendingConnect.then(() => "settled"),
                Bun.sleep(20).then(() => "still pending"),
            ]);

            expect(settledMarker).toBe("still pending");
            expect(driver.pendingConnects).toHaveLength(1);
            expect(driver.pendingConnects[0].target).toBe(target);

            const releasedConnection = driver.pendingConnects[0].resolveWithNewConnection();

            expect(await pendingConnect).toBe(releasedConnection);
            expect(driver.openedConnections).toEqual([releasedConnection]);
        });

        test("a deferred connect can be rejected on command with the exact error", async () => {
            const driver = new FakeDriver().deferConnects();
            const lateFailure = new Error("settled as a failure by the test");

            const pendingConnect = driver.connect(driver.resolveTarget(baseResolution()));
            driver.pendingConnects[0].rejectWith(lateFailure);

            await expect(pendingConnect).rejects.toBe(lateFailure);
        });

        test("several deferred connects park in arrival order and settle independently", async () => {
            const driver = new FakeDriver().deferConnects();
            const target = driver.resolveTarget(baseResolution());

            const firstPending = driver.connect(target);
            const secondPending = driver.connect(target);

            expect(driver.pendingConnects).toHaveLength(2);

            const secondConnection = driver.pendingConnects[1].resolveWithNewConnection();
            const firstConnection = driver.pendingConnects[0].resolveWithNewConnection();

            expect(await secondPending).toBe(secondConnection);
            expect(await firstPending).toBe(firstConnection);
        });
    });
});
