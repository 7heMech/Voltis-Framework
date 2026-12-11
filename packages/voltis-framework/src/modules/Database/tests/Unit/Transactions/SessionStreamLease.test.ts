import { afterEach, describe, expect, test } from "bun:test";

import { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ColumnCipher } from "#voltis/modules/Database/Query/Execution/ColumnCipher";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { ConnectionPool } from "#voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { ConnectionSideConfigMerger } from "#voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { PooledConnection } from "#voltis/modules/Database/Pool/PooledConnection";
import { ProgrammedConnectionFactory } from "#voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { SessionStreamLease } from "#voltis/modules/Database/Transactions/SessionStreamLease";
import { StreamReleaseOutcome } from "#voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { TransactionStreamOpenError } from "#voltis/modules/Database/Errors/TransactionStreamOpenError";
import { TransactionRunnerTestFactory } from "#voltis/modules/Testing/Internal/Database/TransactionRunnerTestFactory";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseConnectionConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { OpenStream } from "#voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { TransactionStatementContext } from "#voltis/modules/Database/Types/TransactionStatementContext";

/**
 * A stream's lease INSIDE a transaction. It shares no machinery with
 * the pooled one and owes the opposite duties: it never releases a
 * connection (the connection is the transaction's), and every unit of
 * its work — the open, each read, the close — is queued on the
 * session, because a transaction runs one statement at a time and a
 * cursor is no exception.
 *
 * Two rules carry the weight. The SLOT is what makes the invariant
 * enforceable: while it is held, every ordinary statement is refused
 * rather than queued behind an iteration that may never end. And the
 * close is CONDITIONAL: a cursor a control statement already closed,
 * or one on a connection that is gone, must not be closed a second
 * time — a native close waits on a ready signal that never arrives.
 */

const STATEMENT: CompiledStatement = { text: "select id from users", parameters: [] };

const POOL_CONFIG_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "session-stream-unit.internal",
    database: "app_db",
    username: "app_user",
};

type SessionHarness = {
    readonly session: TransactionSession;
    readonly fakeConnection: FakeDriverConnection;
    readonly lease: SessionStreamLease;
};

function buildHarness(): SessionHarness
{
    const fakeConnection = new FakeDriverConnection();

    fakeConnection.scriptDefaultResult({ rows: [{ id: 1 }, { id: 2 }], affectedCount: null });

    const pool = new ConnectionPool(
        "session-stream-unit",
        ConnectionSide.Write,
        ConnectionSideConfigMerger.resolvePoolConfig(POOL_CONFIG_ENTRY, ConnectionSide.Write),
        new ProgrammedConnectionFactory().factory,
        (): void => undefined
    );
    const session = new TransactionSession({
        connectionName: "session-stream-unit",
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
        runner: TransactionRunnerTestFactory.forWritePool("session-stream-unit", pool),
    });

    return {
        session,
        fakeConnection,
        lease: new SessionStreamLease(session, STATEMENT, 50, new ColumnCipher(createTestServiceContainer())),
    };
}

function streamStub(): OpenStream
{
    return {
        connectionName: "session-stream-unit",
        isOpen: true,
        statementDescription: { sql: STATEMENT.text, parameterCount: 0 },
        close: async (): Promise<void> => undefined,
        dropFetchedRows: (): void => undefined,
    };
}

function guardedContext(): TransactionStatementContext
{
    return {
        sqlForLog: "select 1",
        parameterCount: 0,
        overriddenPinnedSide: null,
        guard: "guarded",
        countsTowardStatementTotal: true,
    };
}

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to reject, but it resolved");
}

let restoreLogger: () => void = (): void => undefined;

afterEach(() => {
    restoreLogger();
});

/** A control statement's surrender warns; the warning belongs to the session's own suite, so it is captured and ignored here. */
function silenceControlWarnings(): void
{
    restoreLogger = installCapturingLogger().restore;
}

describe("SessionStreamLease", () => {
    describe("claiming the session's one stream slot", () => {
        test("the acquire claims the slot and opens the cursor on the transaction's own connection", async () => {
            const harness = buildHarness();

            await harness.lease.acquire(streamStub());

            expect(harness.session.hasOpenStream).toBe(true);
            expect(harness.fakeConnection.openedCursors).toHaveLength(1);
            expect(harness.fakeConnection.openedCursors[0].batchSize).toBe(50);
        });

        test("a second stream is refused while the first holds the slot — one cursor per connection", async () => {
            const harness = buildHarness();
            const secondLease = new SessionStreamLease(
                harness.session,
                STATEMENT,
                50,
                new ColumnCipher(createTestServiceContainer())
            );

            await harness.lease.acquire(streamStub());

            expect(await captureRejection(() => secondLease.acquire(streamStub())))
                .toBeInstanceOf(TransactionStreamOpenError);
        });

        test("an ordinary statement is refused while the slot is held, rather than queued behind an iteration that may never end", async () => {
            const harness = buildHarness();

            await harness.lease.acquire(streamStub());

            expect(() => harness.session.executeStatement({ text: "select 1", parameters: [] }, guardedContext()))
                .toThrow(TransactionStreamOpenError);
        });

        test("an open that fails surrenders the slot, so the transaction is not left unable to run anything", async () => {
            const harness = buildHarness();

            harness.fakeConnection.simulateDeath();

            expect(await captureRejection(() => harness.lease.acquire(streamStub()))).toBeInstanceOf(ConnectionLostError);
            expect(harness.session.hasOpenStream).toBe(false);
        });

        test("a settled session refuses a stream's acquire at the slot, before any cursor is constructed", async () => {
            const harness = buildHarness();

            await harness.session.settleWith(null, "rolled back");

            expect(await captureRejection(() => harness.lease.acquire(streamStub()))).toBeInstanceOf(TransactionSettledError);
            expect(harness.fakeConnection.openedCursors).toHaveLength(0);
        });
    });

    describe("every read is a unit on the session's queue", () => {
        test("rows arrive in cursor order across reads", async () => {
            const harness = buildHarness();
            const cursor = await harness.lease.acquire(streamStub());

            expect((await cursor.read()).rows).toEqual([{ id: 1 }, { id: 2 }]);
            expect((await cursor.read()).rows).toEqual([]);
        });

        test("a read on a session a previous read aborted is refused BY THE SESSION — it never reaches the cursor", async () => {
            const harness = buildHarness();

            harness.fakeConnection.scriptFailureFor(
                "select id",
                new QueryExecutionError("scripted failure", { sqlState: "22012", sql: STATEMENT.text, parameterCount: 0 })
            );

            const cursor = await harness.lease.acquire(streamStub());

            expect(await captureRejection(() => cursor.read())).toBeInstanceOf(QueryExecutionError);
            expect(harness.session.isAborted).toBe(true);

            const readCountAfterFailure = harness.fakeConnection.openedCursors[0].readCount;

            expect(await captureRejection(() => cursor.read())).toBeInstanceOf(TransactionAbortedError);
            expect(harness.fakeConnection.openedCursors[0].readCount).toBe(readCountAfterFailure);
        });

        test("the cursor's own close() still runs on an aborted session — a cursor on an aborted transaction is exactly what needs closing", async () => {
            const harness = buildHarness();

            harness.fakeConnection.scriptFailureFor(
                "select id",
                new QueryExecutionError("scripted failure", { sqlState: "22012", sql: STATEMENT.text, parameterCount: 0 })
            );

            const cursor = await harness.lease.acquire(streamStub());

            await captureRejection(() => cursor.read());
            await cursor.close();

            expect(harness.fakeConnection.openedCursors[0].isClosed).toBe(true);
        });
    });

    describe("release closes the cursor only when there is something left to close", () => {
        test("an ordinary release closes the cursor and frees the slot — no pool release, the connection is the transaction's", async () => {
            const harness = buildHarness();

            await harness.lease.acquire(streamStub());
            await harness.lease.release(StreamReleaseOutcome.Returned, null);

            expect(harness.fakeConnection.openedCursors[0].isClosed).toBe(true);
            expect(harness.session.hasOpenStream).toBe(false);
            expect(harness.fakeConnection.closeCount).toBe(0);
        });

        test("a cursor an aborted session still holds IS closed — the close is the one unit an abort does not refuse", async () => {
            const harness = buildHarness();

            harness.fakeConnection.scriptFailureFor(
                "select id",
                new QueryExecutionError("scripted failure", { sqlState: "22012", sql: STATEMENT.text, parameterCount: 0 })
            );

            const cursor = await harness.lease.acquire(streamStub());
            const readFailure = await captureRejection(() => cursor.read());

            await harness.lease.release(StreamReleaseOutcome.Failed, readFailure);

            expect(harness.fakeConnection.openedCursors[0].isClosed).toBe(true);
        });

        test("a cursor a control statement already closed is not closed a second time", async () => {
            silenceControlWarnings();

            const harness = buildHarness();

            await harness.lease.acquire(streamStub());
            await harness.session.closeOpenStreamBeforeControl();

            expect(harness.fakeConnection.openedCursors[0].closeCount).toBe(1);

            await harness.lease.release(StreamReleaseOutcome.Returned, null);

            expect(harness.fakeConnection.openedCursors[0].closeCount).toBe(1);
        });

        test("a connection-class failure leaves the cursor alone — a native close waits on a backend that is gone", async () => {
            const harness = buildHarness();

            await harness.lease.acquire(streamStub());
            await harness.lease.release(
                StreamReleaseOutcome.Failed,
                new ConnectionLostError("the transaction's connection", "the backend was terminated")
            );

            expect(harness.fakeConnection.openedCursors[0].closeCount).toBe(0);
            expect(harness.session.hasOpenStream).toBe(false);
        });

        test("a session already doomed by a connection-class abort closes nothing, whatever the failure it is handed", async () => {
            const harness = buildHarness();
            const cursor = await harness.lease.acquire(streamStub());

            harness.fakeConnection.simulateDeath();

            expect(await captureRejection(() => cursor.read())).toBeInstanceOf(ConnectionLostError);
            expect(harness.session.hasConnectionClassAbort).toBe(true);

            await harness.lease.release(StreamReleaseOutcome.Failed, new Error("the row could not be decoded"));

            expect(harness.fakeConnection.openedCursors[0].closeCount).toBe(0);
        });

        test("a release before any acquire does nothing at all", async () => {
            const harness = buildHarness();

            await harness.lease.release(StreamReleaseOutcome.Returned, null);

            expect(harness.fakeConnection.openedCursors).toHaveLength(0);
        });
    });
});
