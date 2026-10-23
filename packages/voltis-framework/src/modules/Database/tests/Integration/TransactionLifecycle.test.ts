import { afterEach, describe, expect, test } from "bun:test";

import { AmbiguousColumnError } from "@voltis/modules/Database/Errors/AmbiguousColumnError";
import { EmptyResultError } from "@voltis/modules/Database/Errors/EmptyResultError";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import {
    CapturingTransport,
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";

// The runner narrates its lifecycle on the Database channel — a bound
// logger is a precondition for every case here (idempotent).
ensureTestLoggerBootstrapped();

type LifecycleHarness = {
    readonly manager: DatabaseManager;
    readonly writeConnections: readonly FakeDriverConnection[];
    readonly readConnections: readonly FakeDriverConnection[];
    writeTexts(): readonly string[];
};

function buildHarness(databaseConfig?: DatabaseConfigShape): LifecycleHarness
{
    const database = FakeDatabase.create({
        ...(databaseConfig === undefined
            ? { extraConnections: { analytics: { driver: "postgres", host: "analytics.internal", database: "metrics_db", username: "app_user" } } }
            : { databaseConfig: databaseConfig }),
        fallbackApplicationName: "fallback-app",
        defaultResult: { rows: [{ answer: 1 }], affectedCount: 1 },
    });

    return {
        manager: database.manager,
        writeConnections: database.connectionsOn("write"),
        readConnections: database.connectionsOn("read"),
        writeTexts: (): readonly string[] => database.statements({ side: "write" }).map((statement) => statement.text),
    };
}

/** The split-sides config for the routing-facing cases. */
function splitSidesConfig(): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: {
                driver: "postgres",
                host: "primary.internal",
                database: "app_db",
                username: "app_user",
                sticky: true,
                read: { host: "replica.internal" },
                write: { host: "primary.internal" },
            },
        },
    };
}

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();
    restoreLogger = installed.restore;
    log().setLevel(LogLevel.DEBUG);

    return installed.transport;
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("transaction lifecycle over the wired connection", () => {
    describe("commit and rollback", () => {
        test("a returning callback wraps its statements in begin/commit on ONE connection, and the value passes through", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            const returnedValue = await connection.transaction(async (transaction) =>
            {
                await transaction.insert("insert into orders (id) values (:id)", { id: 1 });
                await transaction.select("select from inside");

                return "value-through";
            });

            expect(returnedValue).toBe("value-through");
            expect(harness.writeConnections).toHaveLength(1);
            expect(harness.writeTexts()).toEqual([
                "begin",
                "insert into orders (id) values ($1)",
                "select from inside",
                "commit",
            ]);
        });

        test("a throwing callback rolls back — the error propagates unchanged and rollback replaces commit", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();
            const businessFailure = new Error("business rule says no");

            let observedFailure: unknown = null;
            try
            {
                await connection.transaction(async (transaction) =>
                {
                    await transaction.insert("insert into orders (id) values (:id)", { id: 1 });
                    throw businessFailure;
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBe(businessFailure);
            expect(harness.writeTexts()).toEqual([
                "begin",
                "insert into orders (id) values ($1)",
                "rollback",
            ]);
        });

        test("options travel into the begin recipe as composed text and binds", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            await connection.transaction(async () => undefined, {
                isolation: "serializable",
                statementTimeoutMs: 5_000,
            });

            expect(harness.writeTexts()).toEqual([
                "begin isolation level serializable",
                "select set_config('statement_timeout', $1, true)",
                "commit",
            ]);
            expect(harness.writeConnections[0]?.executedStatements[1]?.parameters).toEqual(["5000"]);
        });
    });

    describe("ambient participation", () => {
        test("the handle, the connection surface, and a tagged template all land on the transaction's one connection", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            await connection.transaction(async (transaction) =>
            {
                await transaction.insert("insert via the handle");
                await connection.select("select via the ambient surface");
                await connection.sql`select tagged ${42}`;
            });

            expect(harness.writeConnections).toHaveLength(1);
            expect(harness.writeTexts()).toEqual([
                "begin",
                "insert via the handle",
                "select via the ambient surface",
                "select tagged $1",
                "commit",
            ]);
        });

        test("a DIFFERENT connection name stays outside the transaction — no pretend distributed semantics", async () => {
            const harness = buildHarness();
            const primaryConnection = harness.manager.connection();
            const analyticsConnection = harness.manager.connection("analytics");

            await primaryConnection.transaction(async () =>
            {
                await analyticsConnection.insert("insert into events");
            });

            // Two physical connections: the transaction's own, and the
            // analytics statement's ordinary pooled one — with no
            // transaction control around the analytics work.
            expect(harness.writeConnections).toHaveLength(2);
            const analyticsTexts = harness.writeConnections[1]?.executedStatements.map((statement) => statement.text);
            expect(analyticsTexts).toEqual(["insert into events"]);
        });

        test("a lazy tagged query consumed after settlement throws TransactionSettledError; plain pooled work still runs", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();
            let lazyQuery: PendingQuery<{ answer: number }> | null = null;

            await connection.transaction(async (transaction) =>
            {
                lazyQuery = transaction.sql<{ answer: number }>`select deferred`;
            });

            expect(lazyQuery).not.toBe(null);
            let lateConsumption: unknown = null;
            try
            {
                await lazyQuery!;
            }
            catch (thrown)
            {
                lateConsumption = thrown;
            }

            expect(lateConsumption).toBeInstanceOf(TransactionSettledError);
            expect((lateConsumption as TransactionSettledError).settledOutcome).toBe("committed");

            // The connection itself is unharmed — ordinary pooled work
            // resumes immediately after the transaction.
            const rows = await connection.select("select after the transaction");
            expect(rows).toEqual([{ answer: 1 }]);
        });

        test("a db().sql handle written inside a transaction BINDS to it — consumed after rollback it throws, and the statement never runs anywhere", async () => {
            // Regression: db().sql handles once decided their ambient
            // fate at CONSUMPTION only, so one created inside a
            // transaction but consumed after settlement silently ran on
            // a fresh pooled connection — an insert surviving its own
            // transaction's rollback, with no error to notice.
            const harness = buildHarness();
            const connection = harness.manager.connection();
            let lazyQuery: PendingQuery<{ answer: number }> | null = null;

            let callbackFailure: unknown = null;
            try
            {
                await connection.transaction(async () =>
                {
                    lazyQuery = connection.sql<{ answer: number }>`insert into audits deferred`;
                    throw new Error("roll the transaction back");
                });
            }
            catch (thrown)
            {
                callbackFailure = thrown;
            }
            expect((callbackFailure as Error).message).toBe("roll the transaction back");

            let lateConsumption: unknown = null;
            try
            {
                await (lazyQuery as PendingQuery<{ answer: number }> | null);
            }
            catch (thrown)
            {
                lateConsumption = thrown;
            }

            expect(lateConsumption).toBeInstanceOf(TransactionSettledError);
            expect((lateConsumption as TransactionSettledError).settledOutcome).toBe("rolled back");

            // The bound statement never reached ANY connection — not
            // the transaction's, and not a fresh pooled one.
            expect(harness.writeTexts()).not.toContain("insert into audits deferred");
        });

        test("a db().sql handle written OUTSIDE any transaction keeps the consumption-time rule — consumed inside one, it joins", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            const outsideQuery = connection.sql<{ answer: number }>`select written outside`;

            await connection.transaction(async (transaction) =>
            {
                await transaction.insert("insert inside");
                await outsideQuery;
            });

            // The outside-written handle ran INSIDE the span, on the
            // transaction's own connection, between begin and commit.
            expect(harness.writeTexts()).toEqual([
                "begin",
                "insert inside",
                "select written outside",
                "commit",
            ]);
        });

        test("Promise.all inside a callback is legal but serialised — arrival order holds on the one session", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            await connection.transaction(async (transaction) =>
            {
                await Promise.all([
                    transaction.select("concurrent first"),
                    connection.select("concurrent second"),
                    transaction.select("concurrent third"),
                ]);
            });

            expect(harness.writeTexts()).toEqual([
                "begin",
                "concurrent first",
                "concurrent second",
                "concurrent third",
                "commit",
            ]);
        });
    });

    describe("routing integration — sticky and the pin rung", () => {
        test("BEGIN is a routed write: inside a request frame, a transaction flags sticky and later plain reads stay on the write side", async () => {
            const harness = buildHarness(splitSidesConfig());
            const connection = harness.manager.connection();

            await runInTestRequestScope(async () =>
            {
                await connection.transaction(async (transaction) =>
                {
                    await transaction.insert("insert inside");
                });

                await connection.select("read after the transaction");
            });

            // The read landed on the WRITE side — sticky, flagged by the
            // transaction's own BEGIN.
            expect(harness.writeTexts()).toContain("read after the transaction");
            expect(harness.readConnections.flatMap((fakeConnection) => fakeConnection.executedStatements)).toHaveLength(0);
        });

        test("a fresh frame starts clean — its plain read routes to the read side again", async () => {
            const harness = buildHarness(splitSidesConfig());
            const connection = harness.manager.connection();

            await runInTestRequestScope(async () =>
            {
                await connection.transaction(async (transaction) =>
                {
                    await transaction.insert("insert inside");
                });
            });

            await runInTestRequestScope(async () =>
            {
                await connection.select("read in a fresh frame");
            });

            const readTexts = harness.readConnections.flatMap(
                (fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text)
            );
            expect(readTexts).toEqual(["read in a fresh frame"]);
        });

        test("a read-pinned statement inside a write-side transaction JOINS it — warned once, then debug, with the statement fields", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness(splitSidesConfig());
            const connection = harness.manager.connection();

            await connection.transaction(async () =>
            {
                await connection.read.select("select 1 as first_pin_probe");
                await connection.read.select("select 2 as second_pin_probe");
            });
            await log().flush();

            // Both pinned reads ran on the transaction's write-side
            // connection; the replica saw nothing.
            expect(harness.writeTexts()).toContain("select 1 as first_pin_probe");
            expect(harness.readConnections).toHaveLength(0);

            const overrideReports = capturedLogs.records().filter(
                (record) => record.message.includes("-pinned statement inside the active transaction")
            );
            expect(overrideReports).toHaveLength(2);
            expect(overrideReports[0]?.levelName).toBe("WARN");
            expect(overrideReports[0]?.context["sql"]).toBe("select 1 as first_pin_probe");
            expect(overrideReports[1]?.levelName).toBe("DEBUG");
        });

        test("a pin that AGREES with the transaction's side reports nothing", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness(splitSidesConfig());
            const connection = harness.manager.connection();

            await connection.transaction(async () =>
            {
                await connection.write.select("write-pinned inside a write-side transaction");
            });
            await log().flush();

            const overrideReports = capturedLogs.records().filter(
                (record) => record.message.includes("-pinned statement inside the active transaction")
            );
            expect(overrideReports).toHaveLength(0);
        });
    });

    describe("a layered composition, sequence-asserted", () => {
        test("handle verbs, ambient calls, a tagged template, and a nested transaction() compose into one exact statement sequence", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            const nestedValue = await connection.transaction(async (transaction) =>
            {
                await transaction.insert("outer insert");

                const composedValue = await connection.transaction(async (nestedTransaction) =>
                {
                    // Composition hands the SAME handle to the nested
                    // callback — one physical transaction throughout.
                    expect(nestedTransaction).toBe(transaction);
                    await nestedTransaction.update("nested update");

                    return "from-the-nested-scope";
                });

                await connection.sql`select composed ${7}`;

                return composedValue;
            });

            expect(nestedValue).toBe("from-the-nested-scope");
            expect(harness.writeConnections).toHaveLength(1);
            expect(harness.writeTexts()).toEqual([
                "begin",
                "outer insert",
                'savepoint "voltis_savepoint_1"',
                "nested update",
                'release savepoint "voltis_savepoint_1"',
                "select composed $1",
                "commit",
            ]);
        });
    });

    // Each verb of the handle runs on the transaction's own connection,
    // between its BEGIN and its COMMIT, and answers as its twin on the
    // connection does.
    describe("the handle's own query verbs", () => {
        test("select(), selectOne() and scalar() hand back the rows, the first row or null, and the first value, SQL NULL included", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            const reads = await connection.transaction(async (transaction) =>
            {
                const fakeConnection = harness.writeConnections[0];

                fakeConnection.scriptResultFor("select orders", { rows: [{ id: 1 }, { id: 2 }], affectedCount: 2, columnNames: ["id"] });
                fakeConnection.scriptResultFor("select no orders", { rows: [], affectedCount: 0, columnNames: ["id"] });
                fakeConnection.scriptResultFor("select order total", { rows: [{ total: "2" }], affectedCount: 1, columnNames: ["total"] });
                fakeConnection.scriptResultFor("select missing note", { rows: [{ note: null }], affectedCount: 1, columnNames: ["note"] });

                return {
                    rows: await transaction.select("select orders where id > :id", { id: 0 }),
                    firstRow: await transaction.selectOne("select orders"),
                    noRow: await transaction.selectOne("select no orders"),
                    firstValue: await transaction.scalar("select order total"),
                    nullValue: await transaction.scalar("select missing note"),
                };
            });

            expect(reads).toEqual({ rows: [{ id: 1 }, { id: 2 }], firstRow: { id: 1 }, noRow: null, firstValue: "2", nullValue: null });
            expect(harness.writeTexts()).toEqual([
                "begin",
                "select orders where id > $1",
                "select orders",
                "select no orders",
                "select order total",
                "select missing note",
                "commit",
            ]);
        });

        test("scalar() refuses zero rows and a first column whose name recurs, and the transaction still commits — the statement itself succeeded", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            const refusals = await connection.transaction(async (transaction) =>
            {
                const fakeConnection = harness.writeConnections[0];

                fakeConnection.scriptResultFor("select no total", { rows: [], affectedCount: 0, columnNames: ["total"] });
                fakeConnection.scriptResultFor("select joined ids", { rows: [{ id: 2 }], affectedCount: 1, columnNames: ["id", "code", "id"] });

                return {
                    empty: await FailureCapture.rejection(() => transaction.scalar("select no total"), EmptyResultError),
                    ambiguous: await FailureCapture.rejection(() => transaction.scalar("select joined ids"), AmbiguousColumnError),
                };
            });

            expect(refusals.empty.message).toContain("select no total");
            expect(refusals.ambiguous.message).toContain("select joined ids");
            expect(harness.writeTexts().at(-1)).toBe("commit");
        });

        test("insert(), update() and delete() hand back the affected count, and 0 for a statement that reports none; statement() hands back the count or null as reported", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            const counts = await connection.transaction(async (transaction) =>
            {
                const fakeConnection = harness.writeConnections[0];

                fakeConnection.scriptResultFor("insert two orders", { rows: [], affectedCount: 2 });
                fakeConnection.scriptResultFor("update uncounted orders", { rows: [], affectedCount: null });
                fakeConnection.scriptResultFor("delete one order", { rows: [], affectedCount: 1 });
                fakeConnection.scriptResultFor("create table staged", { rows: [], affectedCount: null });
                fakeConnection.scriptResultFor("update three orders", { rows: [], affectedCount: 3 });

                return {
                    inserted: await transaction.insert("insert two orders"),
                    updatedWithoutCount: await transaction.update("update uncounted orders"),
                    deleted: await transaction.delete("delete one order"),
                    statementWithoutCount: await transaction.statement("create table staged (id int)"),
                    statementCount: await transaction.statement("update three orders"),
                };
            });

            expect(counts).toEqual({ inserted: 2, updatedWithoutCount: 0, deleted: 1, statementWithoutCount: null, statementCount: 3 });
            expect(harness.writeTexts()).toHaveLength(7);
        });

        test("insertReturning(), updateReturning() and deleteReturning() add RETURNING * when the statement has none, and hand back its rows", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            const returned = await connection.transaction(async (transaction) =>
            {
                const fakeConnection = harness.writeConnections[0];

                fakeConnection.scriptResultFor("insert into orders", { rows: [{ id: 7, code: "A1" }], affectedCount: 1, columnNames: ["id", "code"] });
                fakeConnection.scriptResultFor("update orders", { rows: [{ id: 7 }], affectedCount: 1, columnNames: ["id"] });
                fakeConnection.scriptResultFor("delete from orders", { rows: [{ id: 7, code: "B2" }], affectedCount: 1, columnNames: ["id", "code"] });

                return {
                    inserted: await transaction.insertReturning("insert into orders (code) values (:code)", { code: "A1" }),
                    updated: await transaction.updateReturning("update orders set code = 'B2' returning id"),
                    deleted: await transaction.deleteReturning("delete from orders where id = 7;"),
                };
            });

            expect(returned).toEqual({
                inserted: [{ id: 7, code: "A1" }],
                updated: [{ id: 7 }],
                deleted: [{ id: 7, code: "B2" }],
            });
            expect(harness.writeTexts()).toEqual([
                "begin",
                "insert into orders (code) values ($1)\nreturning *",
                "update orders set code = 'B2' returning id",
                "delete from orders where id = 7\nreturning *",
                "commit",
            ]);
        });

        test("unsafeRaw() sends its text verbatim, outside the parameterised path, on the transaction's connection", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            await connection.transaction(async (transaction) =>
            {
                await transaction.unsafeRaw("set local lock_timeout = '1s'; select 1");
            });

            expect(harness.writeConnections).toHaveLength(1);
            expect(harness.writeConnections[0].executedRawTexts).toEqual(["set local lock_timeout = '1s'; select 1"]);
            expect(harness.writeTexts()).toEqual(["begin", "commit"]);
        });

        test("sql`` with identifier() splices a quoted name and binds the values; consumed after the transaction settles, the query is refused", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();
            let lateQuery: PendingQuery | null = null;

            const rows = await connection.transaction(async (transaction) =>
            {
                harness.writeConnections[0].scriptResultFor('from "order lines"', { rows: [{ id: 3 }], affectedCount: 1, columnNames: ["id"] });
                lateQuery = transaction.sql`select id from ${transaction.identifier("order lines")} where id = ${3}`;

                return await transaction.sql`select id from ${transaction.identifier("order lines")} where id = ${3}`;
            });

            expect(rows).toEqual([{ id: 3 }]);
            expect(harness.writeTexts()).toEqual(["begin", 'select id from "order lines" where id = $1', "commit"]);
            expect(harness.writeConnections[0].executedStatements[1]?.parameters).toEqual([3]);

            const lateRefusal = await FailureCapture.rejection(async () => await (lateQuery as PendingQuery | null), TransactionSettledError);

            expect(lateRefusal.settledOutcome).toBe("committed");
            expect(harness.writeTexts()).toHaveLength(3);
        });

        test("truncate() runs on the transaction's connection, its options spelt as Postgres's keywords", async () => {
            const harness = buildHarness();
            const connection = harness.manager.connection();

            await connection.transaction(async (transaction) =>
            {
                await transaction.truncate(teams, { restartIdentity: true, cascade: true }).execute();
            });

            expect(harness.writeConnections).toHaveLength(1);
            expect(harness.writeTexts()).toEqual(["begin", 'truncate table "teams" restart identity cascade', "commit"]);
        });
    });
});
