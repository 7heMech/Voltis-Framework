import { describe, expect, test } from "bun:test";

import { ConnectionSideConfigMerger } from "#voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { ConnectionPool } from "#voltis/modules/Database/Pool/ConnectionPool";
import { PooledConnection } from "#voltis/modules/Database/Pool/PooledConnection";
import { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";
import { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { ProgrammedConnectionFactory } from "#voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import { TransactionRunnerTestFactory } from "#voltis/modules/Testing/Internal/Database/TransactionRunnerTestFactory";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConnectionConfig } from "#voltis/modules/Database/Config/DatabaseConfig";

const POOL_CONFIG_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "runner-factory.internal",
    database: "app_db",
    username: "app_user",
};

/**
 * A session built by hand over one fake connection, carrying the
 * factory's runner.
 */
function buildSession(): { readonly session: TransactionSession; readonly fakeConnection: FakeDriverConnection }
{
    const fakeConnection = new FakeDriverConnection();
    const pool = new ConnectionPool(
        "runner-factory-unit",
        ConnectionSide.Write,
        ConnectionSideConfigMerger.resolvePoolConfig(POOL_CONFIG_ENTRY, ConnectionSide.Write),
        new ProgrammedConnectionFactory().factory,
        (): void => undefined
    );

    fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 0 });

    const session = new TransactionSession({
        connectionName: "runner-factory-unit",
        pool: pool,
        pooledConnection: new PooledConnection(fakeConnection, 0),
        side: ConnectionSide.Write,
        beginModes: {
            isolation: null,
            readOnly: false,
            deferrable: false,
            statementTimeoutMs: null,
            lockTimeoutMs: null,
            idleInTransactionTimeoutMs: null,
        },
        afterCommitHookFailureMode: AfterCommitHookFailureMode.Log,
        slowQueryThresholdMs: null,
        runner: TransactionRunnerTestFactory.forWritePool("runner-factory-unit", pool),
    });

    return { session, fakeConnection };
}

describe("TransactionRunnerTestFactory", () => {
    test("a hand-built session's runner opens the unit of work's flush scope on that session", async () => {
        ensureTestLoggerBootstrapped();

        const { session, fakeConnection } = buildSession();

        const workValue = await session.runner.runFlushScope(session, async () =>
        {
            await session.executeStatement(
                { text: "update accounts set balance = 0", parameters: [] },
                {
                    sqlForLog: "update accounts set balance = 0",
                    parameterCount: 0,
                    overriddenPinnedSide: null,
                    guard: "guarded",
                    countsTowardStatementTotal: true,
                }
            );

            return "flushed";
        });

        // The runner composes the scope's control statements, so the
        // session carries a runner that really drives it — not a stand-in
        // that merely satisfies the type.
        expect(workValue).toBe("flushed");
        expect(fakeConnection.executedStatements.map((statement) => statement.text.toLowerCase())).toEqual([
            'savepoint "voltis_savepoint_1"',
            "update accounts set balance = 0",
            'release savepoint "voltis_savepoint_1"',
        ]);
    });
});
