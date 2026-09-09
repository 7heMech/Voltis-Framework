import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ResultStream } from "@voltis/modules/Database/Query/Execution/ResultStream";
import { StreamIdleTimeoutError } from "@voltis/modules/Database/Errors/StreamIdleTimeoutError";
import { StreamReleaseOutcome } from "@voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DriverCursor } from "@voltis/modules/Database/Types/DriverCursor";
import type { DriverCursorBatch } from "@voltis/modules/Database/Types/DriverCursorBatch";
import type { OpenStream } from "@voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { ProjectionMap } from "@voltis/modules/Database/Query/Execution/ProjectionMap";
import type { RowAssembler } from "@voltis/modules/Database/Query/Execution/RowAssembler";
import type { StreamConnectionLease } from "@voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";

/**
 * The stream's two lifecycle invariants, driven through a cursor whose
 * reads the test settles by hand so every interleaving is exact rather
 * than a race the scheduler may or may not reproduce:
 *
 *   - every release — `close()`, `return()`, the idle watchdog — is
 *     sequenced behind the pull in flight, so a connection is never
 *     given back while its socket still carries an unfinished read;
 *   - a batch that lands after the stream moved on underneath the
 *     read (its transaction took the cursor away) is discarded rather
 *     than handed out, and the next read goes back to the cursor so
 *     the session's own guards answer.
 *
 * Row assembly is not under test: the assembler passes rows through
 * and the projection is a placeholder, which is why both are stubs.
 */

type Deferred<Value> = {
    readonly promise: Promise<Value>;
    readonly resolve: (value: Value) => void;
    readonly reject: (reason: unknown) => void;
};

function deferred<Value>(): Deferred<Value>
{
    let resolve: (value: Value) => void = (): void => undefined;
    let reject: (reason: unknown) => void = (): void => undefined;
    const promise = new Promise<Value>((resolvePromise, rejectPromise) =>
    {
        resolve = resolvePromise;
        reject = rejectPromise;
    });

    return { promise, resolve, reject };
}

/** Lets every queued microtask run — how the tests observe what has settled "so far" without racing the chain. */
async function settleMicrotasks(): Promise<void>
{
    await new Promise((resolve) => setTimeout(resolve, 0));
}

const ROWS: DriverCursorBatch = { rows: [{ id: 1 }, { id: 2 }, { id: 3 }], columnNames: ["id"] };
const EMPTY: DriverCursorBatch = { rows: [], columnNames: ["id"] };

/**
 * A cursor whose reads park until the test settles them, in order —
 * and, per the driver-cursor contract, one that answers every read
 * after `close()` with the empty batch, exactly as a native cursor a
 * control statement already closed would.
 */
class ScriptedCursor implements DriverCursor
{
    public readonly pendingReads: Deferred<DriverCursorBatch>[] = [];
    public closeCount = 0;

    private isClosed = false;

    public read(): Promise<DriverCursorBatch>
    {
        if (this.isClosed)
        {
            return Promise.resolve(EMPTY);
        }

        const pending = deferred<DriverCursorBatch>();

        this.pendingReads.push(pending);

        return pending.promise;
    }

    public async close(): Promise<void>
    {
        this.closeCount += 1;
        this.isClosed = true;
    }
}

/** The lease as the stream sees it: hands the scripted cursor back, records every release, and can hold a release open. */
class ScriptedLease implements StreamConnectionLease
{
    public readonly releases: StreamReleaseOutcome[] = [];
    public readonly releaseFailures: unknown[] = [];

    private releaseGate: Deferred<void> | null = null;
    private acquireGate: Deferred<void> | null = null;

    public constructor(private readonly cursor: ScriptedCursor) {}

    public async acquire(_stream: OpenStream): Promise<DriverCursor>
    {
        if (this.acquireGate !== null)
        {
            await this.acquireGate.promise;
        }

        return this.cursor;
    }

    /** Park the acquire until the test opens the gate — the lever for choreographing what lands while the stream is still opening. */
    public holdAcquireOpen(): Deferred<void>
    {
        this.acquireGate = deferred<void>();

        return this.acquireGate;
    }

    public async release(outcome: StreamReleaseOutcome, failure: unknown): Promise<void>
    {
        this.releases.push(outcome);
        this.releaseFailures.push(failure);

        if (this.releaseGate !== null)
        {
            await this.releaseGate.promise;
        }
    }

    /** Park the next release until the test opens the gate — the lever for observing what waits on a release. */
    public holdReleaseOpen(): Deferred<void>
    {
        this.releaseGate = deferred<void>();

        return this.releaseGate;
    }
}

function buildStream(lease: ScriptedLease, options: { readonly idleTimeoutMs?: number | null } = {}): ResultStream<{ id: number }>
{
    return new ResultStream<{ id: number }>({
        lease,
        projection: {} as unknown as ProjectionMap,
        assembler: {
            assemble: async (result: { readonly rows: readonly unknown[] }): Promise<readonly unknown[]> => result.rows,
        } as unknown as RowAssembler,
        connectionName: "primary",
        statementDescription: { sql: "select id from t", parameterCount: 0 },
        idleTimeoutMs: options.idleTimeoutMs ?? null,
        slowQueryThresholdMs: null,
    });
}

/** A stream with its first read parked: the state every interleaving below starts from. */
async function streamWithReadInFlight(cursor: ScriptedCursor, lease: ScriptedLease): Promise<{
    readonly stream: ResultStream<{ id: number }>;
    readonly firstPull: Promise<IteratorResult<{ id: number }>>;
}>
{
    const stream = buildStream(lease);
    const firstPull = stream.next();

    await settleMicrotasks();
    expect(cursor.pendingReads.length).toBe(1);

    return { stream, firstPull };
}

let capturedLogs: CapturingTransport;
let restoreLogger: () => void = (): void => undefined;

beforeEach(() =>
{
    const installed = installCapturingLogger();

    capturedLogs = installed.transport;
    restoreLogger = installed.restore;
});

afterEach(() =>
{
    restoreLogger();
});

describe("ResultStream", () => {
    describe("every release is sequenced behind the pull in flight", () => {
        test("Regression: close() during an in-flight read waits for the read to land — the release never overtakes it", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const { stream, firstPull } = await streamWithReadInFlight(cursor, lease);

            let closeSettled = false;
            const closing = stream.close().then((): void => { closeSettled = true; });

            await settleMicrotasks();

            // The socket still carries the read: nothing may go back yet.
            expect(closeSettled).toBe(false);
            expect(lease.releases).toEqual([]);

            cursor.pendingReads[0].resolve(ROWS);

            expect(await firstPull).toEqual({ done: false, value: { id: 1 } });

            await closing;

            expect(closeSettled).toBe(true);
            expect(lease.releases).toEqual([StreamReleaseOutcome.Returned]);
        });

        test("return() — what `for await` calls on break — waits the same way and reports the iteration done", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const { stream, firstPull } = await streamWithReadInFlight(cursor, lease);

            const observed: { result: IteratorResult<{ id: number }> | null } = { result: null };
            const returning = stream.return().then((result): void => { observed.result = result; });

            await settleMicrotasks();
            expect(observed.result).toBeNull();
            expect(lease.releases).toEqual([]);

            cursor.pendingReads[0].resolve(ROWS);
            await firstPull;
            await returning;

            expect(observed.result).toEqual({ done: true, value: undefined });
            expect(lease.releases).toEqual([StreamReleaseOutcome.Returned]);
        });

        test("two concurrent close() calls share one release — the second resolves only after the first's release, and the lease is released once", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const { stream, firstPull } = await streamWithReadInFlight(cursor, lease);

            cursor.pendingReads[0].resolve(ROWS);
            await firstPull;

            const releaseGate = lease.holdReleaseOpen();
            let firstCloseSettled = false;
            let secondCloseSettled = false;
            const firstClose = stream.close().then((): void => { firstCloseSettled = true; });
            const secondClose = stream.close().then((): void => { secondCloseSettled = true; });

            await settleMicrotasks();

            // The first close is inside the lease's release; the second
            // is queued behind it rather than resolving on the already
            // flipped phase.
            expect(lease.releases).toEqual([StreamReleaseOutcome.Returned]);
            expect(firstCloseSettled).toBe(false);
            expect(secondCloseSettled).toBe(false);

            releaseGate.resolve();
            await Promise.all([firstClose, secondClose]);

            expect(firstCloseSettled).toBe(true);
            expect(secondCloseSettled).toBe(true);
            expect(lease.releases).toEqual([StreamReleaseOutcome.Returned]);
        });

        test("the idle watchdog still reclaims an abandoned stream through the chain: the next pull throws StreamIdleTimeoutError and the lease sees IdleTimedOut", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const stream = buildStream(lease, { idleTimeoutMs: 5 });
            const firstPull = stream.next();

            await settleMicrotasks();
            cursor.pendingReads[0].resolve(ROWS);

            expect(await firstPull).toEqual({ done: false, value: { id: 1 } });

            // Nobody pulls within the window.
            await new Promise((resolve) => setTimeout(resolve, 40));

            expect(lease.releases).toEqual([StreamReleaseOutcome.IdleTimedOut]);
            expect(capturedLogs.records().some((record) => record.message.includes("without a pull"))).toBe(true);

            const rejection = await stream.next().then(
                (): unknown => null,
                (failure: unknown): unknown => failure
            );

            expect(rejection).toBeInstanceOf(StreamIdleTimeoutError);
        });
    });

    describe("a batch that lands after the stream moved on is never handed out", () => {
        test("Regression: dropFetchedRows() while a read is on the wire — the landed batch is discarded, the re-read meets the closed cursor, and the stream ends", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const { stream, firstPull } = await streamWithReadInFlight(cursor, lease);

            // The session surrenders the slot synchronously, then its
            // queued close runs after the read that was ahead of it —
            // so the read lands with rows, and only then is the cursor gone.
            stream.dropFetchedRows();
            cursor.pendingReads[0].resolve(ROWS);
            await cursor.close();

            expect(await firstPull).toEqual({ done: true, value: undefined });
            expect(lease.releases).toEqual([StreamReleaseOutcome.Exhausted]);
        });

        test("after dropFetchedRows(), the re-read's failure is the consumer's answer — the session's error surfaces and the lease sees Failed", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const { stream, firstPull } = await streamWithReadInFlight(cursor, lease);
            const sessionError = new Error("the transaction on 'primary' has already settled");

            stream.dropFetchedRows();
            cursor.pendingReads[0].resolve(ROWS);
            await settleMicrotasks();

            // The discard forced a re-read; the session refuses it.
            expect(cursor.pendingReads.length).toBe(2);
            cursor.pendingReads[1].reject(sessionError);

            const rejection = await firstPull.then(
                (): unknown => null,
                (failure: unknown): unknown => failure
            );

            expect(rejection).toBe(sessionError);
            expect(lease.releases).toEqual([StreamReleaseOutcome.Failed]);
            expect(lease.releaseFailures).toEqual([sessionError]);
        });

        test("dropFetchedRows() while the stream is still opening changes nothing — the batch that opens it is delivered", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const acquireGate = lease.holdAcquireOpen();
            const stream = buildStream(lease);
            const firstPull = stream.next();

            await settleMicrotasks();
            expect(cursor.pendingReads.length).toBe(0);

            // A control statement racing the cursor open: there is no
            // cursor to lose yet and nothing fetched to drop, so the read
            // that follows the open is the stream's own first read.
            stream.dropFetchedRows();
            acquireGate.resolve();
            await settleMicrotasks();

            expect(cursor.pendingReads.length).toBe(1);
            cursor.pendingReads[0].resolve(ROWS);

            expect(await firstPull).toEqual({ done: false, value: { id: 1 } });
        });

        test("rows already handed out stay handed out; the buffered remainder is what a drop discards", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const { stream, firstPull } = await streamWithReadInFlight(cursor, lease);

            cursor.pendingReads[0].resolve(ROWS);

            expect(await firstPull).toEqual({ done: false, value: { id: 1 } });

            // Rows 2 and 3 sit in the buffer when the transaction takes
            // the cursor; they are not part of an answer the stream can
            // finish, so the next pull reads again rather than serving them.
            stream.dropFetchedRows();
            await cursor.close();

            expect(await stream.next()).toEqual({ done: true, value: undefined });
            expect(lease.releases).toEqual([StreamReleaseOutcome.Exhausted]);
        });
    });
});
