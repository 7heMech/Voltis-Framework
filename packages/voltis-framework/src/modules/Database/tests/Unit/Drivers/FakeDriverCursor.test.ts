import { describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { FakeDriverCursor } from "@voltis/modules/Testing/Internal/Database/FakeDriverCursor";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { FakeDriverCursorScript } from "@voltis/modules/Testing/Internal/Database/FakeDriverCursor";

/**
 * The fake cursor's own pins. The shared driver contract already
 * proves the SEMANTICS both implementations owe a consumer; what is
 * pinned here is the fake's fidelity to the shapes real Postgres
 * produces — the SQLSTATE behind a refusal, the batch a mid-stream
 * failure does NOT deliver, and the attempt-based recording every
 * suite above reads. A fake that drifts here silently invalidates
 * every stream test that rests on it.
 */

const STATEMENT: CompiledStatement = { text: "select id from users", parameters: [] };

const ROWS: readonly DatabaseRow[] = [{ id: 1 }, { id: 2 }, { id: 3 }];

function cursorOver(script: FakeDriverCursorScript, batchSize: number = 2): FakeDriverCursor
{
    return new FakeDriverCursor({
        statement: STATEMENT,
        batchSize,
        script,
        resolveConnectionLoss: (): null => null,
    });
}

function batchesScript(rows: readonly DatabaseRow[] = ROWS): FakeDriverCursorScript
{
    return { kind: "batches", rows, columnNames: ["id"] };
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

    throw new Error("expected the read to reject, but it resolved");
}

describe("FakeDriverCursor", () => {
    describe("serving a scripted result set", () => {
        test("rows are sliced at the batch size, and the final short batch is served whole", async () => {
            const cursor = cursorOver(batchesScript());

            expect((await cursor.read()).rows).toEqual([{ id: 1 }, { id: 2 }]);
            expect((await cursor.read()).rows).toEqual([{ id: 3 }]);
        });

        test("every batch carries the column names, exhaustion included — the projection order has no other carrier", async () => {
            const cursor = cursorOver(batchesScript());

            expect((await cursor.read()).columnNames).toEqual(["id"]);
            expect((await cursor.read()).columnNames).toEqual(["id"]);
            expect(await cursor.read()).toEqual({ rows: [], columnNames: ["id"] });
        });

        test("a cursor over no rows answers the empty batch immediately, still carrying its column names", async () => {
            const cursor = cursorOver(batchesScript([]));

            expect(await cursor.read()).toEqual({ rows: [], columnNames: ["id"] });
        });

        test("the statement and batch size are exposed, so a test can assert what the lease opened with", () => {
            const cursor = cursorOver(batchesScript(), 25);

            expect(cursor.statement).toBe(STATEMENT);
            expect(cursor.batchSize).toBe(25);
        });
    });

    describe("a scripted failure", () => {
        test("rejects EVERY read with the same instance — a native cursor stays in its error state", async () => {
            const scriptedError = new Error("the portal is in an error state");
            const cursor = cursorOver({ kind: "failure", error: scriptedError });

            expect(await captureRejection(() => cursor.read())).toBe(scriptedError);
            expect(await captureRejection(() => cursor.read())).toBe(scriptedError);
        });

        test("still closes — a portal that failed is exactly the one that needs closing", async () => {
            const cursor = cursorOver({ kind: "failure", error: new Error("boom") });

            await captureRejection(() => cursor.read());

            await expect(cursor.close()).resolves.toBeUndefined();
            expect(cursor.isClosed).toBe(true);
        });
    });

    describe("a failure part way through the rows", () => {
        test("whole batches are served until the fetch that would REACH the failing row, which serves nothing", async () => {
            // The rows already fetched are the consumer's; the fetch
            // that meets the bad row comes back empty-handed, which is
            // why a stream cannot simply retry from where it stopped.
            const scriptedError = new Error("division by zero");
            const cursor = cursorOver({
                kind: "batches-then-failure",
                rows: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
                columnNames: ["id"],
                failAfterRows: 2,
                error: scriptedError,
            });

            expect((await cursor.read()).rows).toEqual([{ id: 1 }, { id: 2 }]);
            expect(await captureRejection(() => cursor.read())).toBe(scriptedError);
        });

        test("the failure stands on every later read, exactly as a scripted first-read failure does", async () => {
            const scriptedError = new Error("division by zero");
            const cursor = cursorOver({
                kind: "batches-then-failure",
                rows: [{ id: 1 }, { id: 2 }],
                columnNames: ["id"],
                failAfterRows: 0,
                error: scriptedError,
            });

            expect(await captureRejection(() => cursor.read())).toBe(scriptedError);
            expect(await captureRejection(() => cursor.read())).toBe(scriptedError);
        });
    });

    describe("a connection that is gone", () => {
        test("the read rejects with whatever the connection reports, ahead of any scripted rows", async () => {
            const connectionLoss = new ConnectionLostError("the fake target", "the backend was terminated");
            const cursor = new FakeDriverCursor({
                statement: STATEMENT,
                batchSize: 2,
                script: batchesScript(),
                resolveConnectionLoss: (): ConnectionLostError => connectionLoss,
            });

            expect(await captureRejection(() => cursor.read())).toBe(connectionLoss);
        });
    });

    describe("closing", () => {
        test("close is idempotent, and a read afterwards is the EMPTY batch carrying the names already served", async () => {
            const cursor = cursorOver(batchesScript());

            await cursor.read();
            await cursor.close();
            await cursor.close();

            expect(cursor.isClosed).toBe(true);
            expect(await cursor.read()).toEqual({ rows: [], columnNames: ["id"] });
        });

        test("a cursor closed before serving anything has no names to report", async () => {
            const cursor = cursorOver(batchesScript());

            await cursor.close();

            expect(await cursor.read()).toEqual({ rows: [], columnNames: [] });
        });

        test("a scripted close failure rejects, counts the attempt — and the cursor is CLOSED regardless", async () => {
            // Fidelity with the connection's own close: once a close has
            // been called, nothing may read from the portal again,
            // whether the close settled or rejected.
            const closeError = new Error("the portal close failed");
            const cursor = cursorOver(batchesScript()).scriptCloseFailure(closeError);

            expect(await captureRejection(() => cursor.close())).toBe(closeError);
            expect(cursor.closeCount).toBe(1);
            expect(cursor.isClosed).toBe(true);
            expect((await cursor.read()).rows).toEqual([]);
        });
    });

    describe("attempt-based recording", () => {
        test("reads and closes count every attempt, rejected ones included", async () => {
            const cursor = cursorOver({ kind: "failure", error: new Error("boom") });

            await captureRejection(() => cursor.read());
            await captureRejection(() => cursor.read());
            await cursor.close();

            expect(cursor.readCount).toBe(2);
            expect(cursor.closeCount).toBe(1);
        });
    });

    describe("what the CONNECTION scripts into a cursor", () => {
        test("stacked text opens the cursor and fails from the first read with the SERVER's exact shape", async () => {
            // The contract case pins only the class, because SQLSTATEs
            // are not contract material; this keeps the mirrored shape
            // aligned with what real Postgres sends — from the READ,
            // because the open sends nothing.
            const connection = new FakeDriverConnection();
            const cursor = await connection.openCursor({ text: "select 1; select 2", parameters: [] }, 10);
            const reason = await captureRejection(() => cursor.read());

            expect(reason).toBeInstanceOf(QueryExecutionError);
            expect((reason as QueryExecutionError).sqlState).toBe("42601");
            expect((reason as QueryExecutionError).message).toContain(
                "cannot insert multiple commands into a prepared statement"
            );
        });

        test("the cursor is recorded at the ATTEMPT, so a refused open is still visible to the test", async () => {
            const connection = new FakeDriverConnection();

            connection.simulateDeath();

            await expect(connection.openCursor(STATEMENT, 10)).rejects.toBeInstanceOf(ConnectionLostError);
            expect(connection.openedCursors).toHaveLength(1);
        });

        test("a statement scripted to fail PART WAY THROUGH rejects execute() outright — the whole set is materialised there", async () => {
            const scriptedError = new QueryExecutionError("division by zero", {
                sqlState: "22012",
                sql: "select mid-stream",
                parameterCount: 0,
            });
            const connection = new FakeDriverConnection().scriptCursorFailureAfterRowsFor(
                "select mid-stream",
                { rows: ROWS, affectedCount: 3 },
                2,
                scriptedError
            );

            expect(await captureRejection(() => connection.execute({ text: "select mid-stream", parameters: [] })))
                .toBe(scriptedError);
        });

        test("a parameter echo travels through the cursor path, so a bound value is provably read there too", async () => {
            const connection = new FakeDriverConnection().scriptParameterEchoFor("select echo");
            const cursor = await connection.openCursor({ text: "select echo", parameters: ["carried"] }, 10);

            expect((await cursor.read()).rows).toEqual([{ echoed: "carried" }]);
        });

        test("a computed result answers each statement from its own binds, through execute() and the cursor path alike", async () => {
            const heldIds = new Set<unknown>([7]);
            const connection = new FakeDriverConnection().scriptComputedResultFor("select exists", (statement) => ({
                rows: [{ exists: heldIds.has(statement.parameters.at(0)) }],
                affectedCount: 1,
            }));

            const heldAnswer = await connection.execute({ text: "select exists (…)", parameters: [7] });
            const missingAnswer = await connection.execute({ text: "select exists (…)", parameters: [8] });
            const cursor = await connection.openCursor({ text: "select exists (…)", parameters: [7] }, 10);

            expect(heldAnswer.rows).toEqual([{ exists: true }]);
            expect(heldAnswer.columnNames).toEqual(["exists"]);
            expect(missingAnswer.rows).toEqual([{ exists: false }]);
            expect((await cursor.read()).rows).toEqual([{ exists: true }]);
        });

        test("a computed result that throws rejects execute() with that error, as a failing statement would", async () => {
            const computedFailure = new Error("the scenario refuses this statement");
            const connection = new FakeDriverConnection().scriptComputedResultFor("select exists", () =>
            {
                throw computedFailure;
            });

            expect(await captureRejection(() => connection.execute({ text: "select exists (…)", parameters: [] }))).toBe(computedFailure);
        });

        test("an unscripted statement's cursor serves the connection's default result", async () => {
            const connection = new FakeDriverConnection().scriptDefaultResult({ rows: [{ fallback: true }], affectedCount: 1 });
            const cursor = await connection.openCursor({ text: "select anything", parameters: [] }, 10);

            expect((await cursor.read()).rows).toEqual([{ fallback: true }]);
        });
    });
});
