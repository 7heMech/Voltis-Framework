import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { TransactionAbortedError } from "@voltis/modules/Database/Errors/TransactionAbortedError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import {
    CapturingTransport,
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

ensureTestLoggerBootstrapped();

type SettleHarness = {
    readonly manager: DatabaseManager;
    readonly connection: DatabaseConnection;
    readonly openedConnections: FakeDriverConnection[];
    textsOf(connectionIndex: number): readonly string[];
};

function buildHarness(options: { readonly transactions?: { readonly defaultRetries?: number } } = {}): SettleHarness
{
    const openedConnections: FakeDriverConnection[] = [];
    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [{ answer: 1 }], affectedCount: 1 });
            openedConnections.push(fakeConnection);
        },
    });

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
            ...(options.transactions === undefined ? {} : { transactions: options.transactions }),
            connections: {
                primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
            },
        },
        container,
        "fallback-app",
        driver
    );

    return {
        manager,
        connection: manager.connection(),
        openedConnections,
        textsOf: (connectionIndex: number): readonly string[] =>
            (openedConnections[connectionIndex]?.executedStatements ?? []).map((statement) => statement.text),
    };
}

function queryFailure(fragmentText: string): QueryExecutionError
{
    return new QueryExecutionError("scripted failure", { sqlState: "57014", sql: fragmentText, parameterCount: 0 });
}

function connectionLoss(detail: string): ConnectionLostError
{
    return new ConnectionLostError("postgres://fake:***@fake-host:5432/fake_database", detail);
}

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();
    restoreLogger = installed.restore;

    return installed.transport;
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("settle safety — a connection never returns to the pool dirty", () => {
    test("a failed COMMIT statement evicts the possibly-in-transaction connection and the failure propagates", async () => {
        const harness = buildHarness();

        let observedFailure: unknown = null;
        try
        {
            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.insert("insert before the failing commit");
                harness.openedConnections[0]?.scriptFailureFor("commit", queryFailure("commit"));
            });
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }

        expect(observedFailure).toBeInstanceOf(QueryExecutionError);
        expect(harness.connection.stats().write.evictedTotal).toBe(1);

        // The pool healed: the next transaction runs on a FRESH physical
        // connection, never the possibly-still-in-transaction corpse.
        await harness.connection.transaction(async (transaction) =>
        {
            await transaction.select("select on the replacement");
        });
        expect(harness.openedConnections).toHaveLength(2);
        expect(harness.textsOf(1)).toEqual(["begin", "select on the replacement", "commit"]);
    });

    test("a failed ROLLBACK is logged and evicts — but the callback's OWN error is the one that propagates", async () => {
        const capturedLogs = captureLogs();
        const harness = buildHarness();
        const businessFailure = new Error("the business failure that caused the rollback");

        let observedFailure: unknown = null;
        try
        {
            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.insert("insert before the throw");
                harness.openedConnections[0]?.scriptFailureFor("rollback", queryFailure("rollback"));
                throw businessFailure;
            });
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }
        await log().flush();

        // The teardown failure never masks the failure that caused it.
        expect(observedFailure).toBe(businessFailure);
        expect(harness.connection.stats().write.evictedTotal).toBe(1);

        const rollbackWarnings = capturedLogs.records().filter(
            (record) => record.levelName === "WARN" && record.message.includes("ROLLBACK on 'primary' failed")
        );
        expect(rollbackWarnings).toHaveLength(1);
    });

    test("a connection-class failure mid-callback SKIPS the rollback — there is no session to send it to", async () => {
        const harness = buildHarness();

        let observedFailure: unknown = null;
        try
        {
            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.insert("insert before the death");
                harness.openedConnections[0]?.simulateDeath();
                await transaction.select("select on a dead connection");
            });
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }

        expect(observedFailure).toBeInstanceOf(ConnectionLostError);

        // No rollback was ever sent to the corpse. (The fake records
        // ATTEMPTS, so the select that died at the dead-connection
        // guard appears in the log — what matters is that settlement
        // skipped its terminal statement entirely.)
        expect(harness.textsOf(0)).not.toContain("rollback");
        expect(harness.textsOf(0)).toContain("insert before the death");
        expect(harness.connection.stats().write.evictedTotal).toBe(1);
    });

    test("a failure inside the BEGIN recipe evicts the connection and the callback never runs", async () => {
        const harness = buildHarness();
        let callbackRan = false;

        // The recipe failure needs scripting BEFORE the connection
        // exists: pre-create it by running one throwaway statement.
        await harness.connection.select("warm the pool");
        harness.openedConnections[0]?.scriptFailureFor("set_config", queryFailure("set_config"));

        let observedFailure: unknown = null;
        try
        {
            await harness.connection.transaction(async () =>
            {
                callbackRan = true;
            }, { statementTimeoutMs: 5_000 });
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }

        expect(observedFailure).toBeInstanceOf(QueryExecutionError);
        expect(callbackRan).toBe(false);

        // `begin` succeeded before the timeout statement failed — a
        // possibly-open transaction, so the connection is evicted, never
        // returned warm.
        expect(harness.textsOf(0)).toEqual([
            "warm the pool",
            "begin",
            "select set_config('statement_timeout', $1, true)",
        ]);
        expect(harness.connection.stats().write.evictedTotal).toBe(1);
    });

    test("COMMIT lost to the connection is the one genuine ambiguity — warned, NEITHER hook queue runs, and never retried", async () => {
        const capturedLogs = captureLogs();
        const harness = buildHarness({ transactions: { defaultRetries: 3 } });
        const hookRuns: string[] = [];

        let observedFailure: unknown = null;
        try
        {
            await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterCommit(() => { hookRuns.push("afterCommit"); });
                transaction.afterRollback(() => { hookRuns.push("afterRollback"); });
                await transaction.insert("insert before the ambiguous commit");
                harness.openedConnections[0]?.scriptFailureFor("commit", connectionLoss("acknowledgement lost"));
            });
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }
        await log().flush();

        expect(observedFailure).toBeInstanceOf(ConnectionLostError);

        // Durability is unproven in BOTH directions, so neither queue
        // may run — and retrying could apply the work twice, so the
        // armed defaultRetries must not fire (exactly one begin).
        expect(hookRuns).toEqual([]);
        expect(harness.textsOf(0).filter((text) => text === "begin")).toHaveLength(1);

        const ambiguityWarnings = capturedLogs.records().filter(
            (record) => record.levelName === "WARN" && record.message.includes("outcome is UNKNOWN")
        );
        expect(ambiguityWarnings).toHaveLength(1);
    });

    describe("commit honesty on an aborted session", () => {
        test("a callback that swallows its failure and RETURNS never sends COMMIT — the span settles rolled back and throws the typed error", async () => {
            // Regression: the callback settle path once sent COMMIT
            // unconditionally when the callback resolved. Postgres
            // answers COMMIT inside an aborted transaction with a
            // silent ROLLBACK and no error, so the module reported
            // "committed" — and fired afterCommit hooks — for work the
            // server had discarded.
            const harness = buildHarness();
            const hookRuns: string[] = [];

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    transaction.afterCommit(() => { hookRuns.push("afterCommit"); });
                    transaction.afterRollback(() => { hookRuns.push("afterRollback"); });
                    harness.openedConnections[0]?.scriptFailureFor("doomed insert", queryFailure("doomed insert"));

                    try
                    {
                        await transaction.insert("doomed insert");
                    }
                    catch
                    {
                        // The classic "log it and carry on" mistake,
                        // demonstrated deliberately — then RETURN with
                        // no further statement.
                    }
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionAbortedError);
            expect(((observedFailure as TransactionAbortedError).cause as QueryExecutionError).sqlState).toBe("57014");

            // ROLLBACK went to the server, COMMIT never did — and only
            // the rollback queue ran.
            expect(harness.textsOf(0)).toContain("rollback");
            expect(harness.textsOf(0)).not.toContain("commit");
            expect(hookRuns).toEqual(["afterRollback"]);

            // The session was healthy (the abort is transaction state,
            // not connection state) — a real ROLLBACK settled it, so
            // nothing is evicted.
            expect(harness.connection.stats().write.evictedTotal).toBe(0);
        });

        test("a foreign ConnectionLostError escaping a HEALTHY callback still sends ROLLBACK — the connection returns clean, never in-transaction", async () => {
            // Regression: the rollback settle path once skipped the
            // terminal statement for ANY ConnectionLostError leaving
            // the callback — including one from a different
            // connection's socket — and released the healthy, still
            // in-transaction connection warm to the next borrower.
            const harness = buildHarness();
            const foreignLoss = connectionLoss("the analytics socket died");

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    await transaction.insert("insert before the foreign loss");

                    // The error merely PASSES THROUGH this callback —
                    // this session never saw a statement fail and its
                    // own connection is alive.
                    throw foreignLoss;
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBe(foreignLoss);
            expect(harness.textsOf(0)).toContain("rollback");
            expect(harness.connection.stats().write.evictedTotal).toBe(0);

            // The SAME physical connection serves the next caller —
            // proof it came home clean rather than being evicted or
            // abandoned mid-transaction.
            await harness.connection.select("select after the foreign loss");
            expect(harness.openedConnections).toHaveLength(1);
        });
    });
});
