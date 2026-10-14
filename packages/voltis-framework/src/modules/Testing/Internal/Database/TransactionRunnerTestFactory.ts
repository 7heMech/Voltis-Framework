import { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import type { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { RawSqlCompiler } from "@voltis/modules/Database/Sql/RawSqlCompiler";
import { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import { TransactionRunner } from "@voltis/modules/Database/Transactions/TransactionRunner";
import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Builds the runner a hand-built `TransactionSession` belongs to, for
 * suites that construct a session directly to test it in isolation. A
 * session always carries the runner that opened it, which opens the
 * unit of work's flush scopes on it; this one has no read side, no
 * retries and no slow-query thresholds, and sends nothing until a test
 * drives it.
 */
export class TransactionRunnerTestFactory
{
    public static readonly displayName: string = "TransactionRunnerTestFactory";

    public static forWritePool(connectionName: string, writePool: ConnectionPool): TransactionRunner
    {
        const dialect = new PostgresDialect();
        const container = createTestServiceContainer();

        return new TransactionRunner({
            connectionName: connectionName,
            writePool: writePool,
            readPool: null,
            router: new ReadWriteRouter(connectionName, false, true, container),
            dialect: dialect,
            rawCompiler: new RawSqlCompiler(dialect),
            taggedCompiler: new TaggedSqlCompiler(dialect),
            container: container,
            defaultRetries: 0,
            configuredIdleInTransactionTimeoutMs: null,
            defaultAfterCommitHookFailureMode: AfterCommitHookFailureMode.Log,
            slowQueryThresholdMs: null,
            slowTransactionThresholdMs: null,
        });
    }
}
