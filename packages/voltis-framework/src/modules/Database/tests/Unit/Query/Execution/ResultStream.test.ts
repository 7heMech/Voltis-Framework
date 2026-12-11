import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { FakeDriverCursor } from "#voltis/modules/Testing/Internal/Database/FakeDriverCursor";
import { ResultStream } from "#voltis/modules/Database/Query/Execution/ResultStream";
import { StreamIdleTimeoutError } from "#voltis/modules/Database/Errors/StreamIdleTimeoutError";
import { StreamReleaseOutcome } from "#voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { DriverCursorBatch } from "#voltis/modules/Database/Types/DriverCursorBatch";
import type { OpenStream } from "#voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { ProjectionMap } from "#voltis/modules/Database/Query/Execution/ProjectionMap";
import type { RowAssembler } from "#voltis/modules/Database/Query/Execution/RowAssembler";
import type { StreamConnectionLease } from "#voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";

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
    public acquireCount = 0;

    private releaseGate: Deferred<void> | null = null;
    private acquireGate: Deferred<void> | null = null;
    private acquireFailure: Error | null = null;
    private releaseFailure: Error | null = null;

    public constructor(private readonly cursor: DriverCursor) {}

    public async acquire(_stream: OpenStream): Promise<DriverCursor>
    {
        this.acquireCount += 1;

        if (this.acquireGate !== null)
        {
            await this.acquireGate.promise;
        }

        if (this.acquireFailure !== null)
        {
            throw this.acquireFailure;
        }

        return this.cursor;
    }

    /** Make every acquire reject — the pooled lease's own unwind has already run by the time it does. */
    public failAcquireWith(error: Error): this
    {
        this.acquireFailure = error;

        return this;
    }

    /** Make every release reject, after recording the outcome it was asked for. */
    public failReleaseWith(error: Error): this
    {
        this.releaseFailure = error;

        return this;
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

        if (this.releaseFailure !== null)
        {
            throw this.releaseFailure;
        }
    }

    /** Park the next release until the test opens the gate — the lever for observing what waits on a release. */
    public holdReleaseOpen(): Deferred<void>
    {
        this.releaseGate = deferred<void>();

        return this.releaseGate;
    }
}

type StreamOptions = {
    readonly idleTimeoutMs?: number | null;
    readonly slowQueryThresholdMs?: number | null;
    readonly assemble?: (result: { readonly rows: readonly unknown[] }) => Promise<readonly unknown[]>;
};

function buildStream(lease: StreamConnectionLease, options: StreamOptions = {}): ResultStream<{ id: number }>
{
    return new ResultStream<{ id: number }>({
        lease,
        projection: {} as unknown as ProjectionMap,
        assembler: {
            assemble: options.assemble
                ?? (async (result: { readonly rows: readonly unknown[] }): Promise<readonly unknown[]> => result.rows),
        } as unknown as RowAssembler,
        connectionName: "primary",
        statementDescription: { sql: "select id from t", parameterCount: 0 },
        idleTimeoutMs: options.idleTimeoutMs ?? null,
        slowQueryThresholdMs: options.slowQueryThresholdMs ?? null,
    });
}

/**
 * A cursor that answers immediately — the shared fake, so the cases
 * that do not choreograph a read observe exactly what the driver
 * contract guarantees (batch slicing, `columnNames` on every batch,
 * the empty batch at exhaustion).
 */
function batchCursor(rows: readonly DatabaseRow[], batchSize: number): FakeDriverCursor
{
    return new FakeDriverCursor({
        statement: { text: "select id from t", parameters: [] },
        batchSize,
        script: { kind: "batches", rows, columnNames: ["id"] },
        resolveConnectionLoss: (): null => null,
    });
}

function failingCursor(error: Error): FakeDriverCursor
{
    return new FakeDriverCursor({
        statement: { text: "select id from t", parameters: [] },
        batchSize: 2,
        script: { kind: "failure", error },
        resolveConnectionLoss: (): null => null,
    });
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

    throw new Error("expected the pull to reject, but it resolved");
}

async function collectRows(stream: ResultStream<{ id: number }>): Promise<number[]>
{
    const collected: number[] = [];

    for await (const row of stream)
    {
        collected.push(row.id);
    }

    return collected;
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

/**
 * Records the delay of every timer whose `unref()` is called while
 * installed — the only way to observe that an armed watchdog is
 * unref'd, which is what keeps an abandoned stream from holding the
 * process open.
 */
function captureUnreffedDelays(): { readonly delays: number[]; readonly restore: () => void }
{
    const delays: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;

    globalThis.setTimeout = ((handler: never, timeout?: number, ...args: never[]): unknown =>
    {
        const timer = originalSetTimeout(handler, timeout, ...args) as unknown as { unref: () => unknown };
        const originalUnref = timer.unref.bind(timer);

        timer.unref = (): unknown =>
        {
            delays.push(timeout ?? 0);

            return originalUnref();
        };

        return timer;
    }) as unknown as typeof globalThis.setTimeout;

    return {
        delays,
        restore: (): void =>
        {
            globalThis.setTimeout = originalSetTimeout;
        },
    };
}

let capturedLogs: CapturingTransport;
let restoreLogger: () => void = (): void => undefined;

beforeEach(() =>
{
    const installed = installCapturingLogger();

    capturedLogs = installed.transport;
    restoreLogger = installed.restore;
    // The stream's own lifecycle lines are debug-level on a framework
    // channel, so both gates have to be open for a test to see them.
    getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);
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

    describe("laziness — nothing is held until the first pull", () => {
        test("a stream that is never pulled acquires no connection and opens no cursor", () => {
            const cursor = batchCursor([{ id: 1 }], 2);
            const lease = new ScriptedLease(cursor);
            const stream = buildStream(lease);

            expect(lease.acquireCount).toBe(0);
            expect(cursor.readCount).toBe(0);
            expect(stream.isOpen).toBe(false);
        });

        test("the first pull acquires through the lease and records the open on the Database channel", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }], 2));
            const stream = buildStream(lease);

            await stream.next();

            await flushTestLogger();

            expect(lease.acquireCount).toBe(1);
            expect(stream.isOpen).toBe(true);
            expect(capturedLogs.records().some((record) => record.message === "Stream opened on 'primary'.")).toBe(true);

            await stream.close();
        });

        test("an acquire failure leaves the stream spent and releases nothing — the lease unwound whatever it took", async () => {
            const acquireFailure = new Error("the pool had nothing to give");
            const lease = new ScriptedLease(batchCursor([{ id: 1 }], 2)).failAcquireWith(acquireFailure);
            const stream = buildStream(lease);

            expect(await captureRejection(() => stream.next())).toBe(acquireFailure);
            expect(stream.isOpen).toBe(false);
            expect(lease.releases).toEqual([]);

            // Spent: a stream whose open failed never opens again.
            expect(await stream.next()).toEqual({ done: true, value: undefined });
            expect(lease.acquireCount).toBe(1);
        });

        test("close() before the first pull releases nothing — there is no connection to give back", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }], 2));
            const stream = buildStream(lease);

            await stream.close();

            expect(lease.acquireCount).toBe(0);
            expect(lease.releases).toEqual([]);
            expect(await stream.next()).toEqual({ done: true, value: undefined });
        });
    });

    describe("handing out rows", () => {
        test("rows arrive one at a time in cursor order, across batch boundaries", async () => {
            const cursor = batchCursor([{ id: 1 }, { id: 2 }, { id: 3 }], 2);
            const stream = buildStream(new ScriptedLease(cursor));

            expect(await stream.next()).toEqual({ done: false, value: { id: 1 } });
            expect(await stream.next()).toEqual({ done: false, value: { id: 2 } });

            // The buffer is spent, so this row costs a second batch.
            expect(cursor.readCount).toBe(1);
            expect(await stream.next()).toEqual({ done: false, value: { id: 3 } });
            expect(cursor.readCount).toBe(2);
        });

        test("an empty batch exhausts the stream: the pull is done and the lease is released as Exhausted", async () => {
            const cursor = batchCursor([{ id: 1 }], 2);
            const lease = new ScriptedLease(cursor);
            const stream = buildStream(lease);

            await stream.next();

            expect(await stream.next()).toEqual({ done: true, value: undefined });
            expect(lease.releases).toEqual([StreamReleaseOutcome.Exhausted]);
            expect(stream.isOpen).toBe(false);
        });

        test("a spent stream keeps answering done and is never released twice", async () => {
            const lease = new ScriptedLease(batchCursor([], 2));
            const stream = buildStream(lease);

            expect(await stream.next()).toEqual({ done: true, value: undefined });
            expect(await stream.next()).toEqual({ done: true, value: undefined });
            expect(lease.releases).toEqual([StreamReleaseOutcome.Exhausted]);
        });

        test("two overlapping next() calls resolve in order over ONE cursor read", async () => {
            const cursor = batchCursor([{ id: 1 }, { id: 2 }], 2);
            const stream = buildStream(new ScriptedLease(cursor));

            const [first, second] = await Promise.all([stream.next(), stream.next()]);

            expect(first).toEqual({ done: false, value: { id: 1 } });
            expect(second).toEqual({ done: false, value: { id: 2 } });

            // Unserialised, the second pull would have issued a read of
            // its own and both callers could have been handed row 1.
            expect(cursor.readCount).toBe(1);

            await stream.close();
        });

        test("`for await` walks every row and ends by releasing the connection", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }, { id: 3 }], 2));
            const stream = buildStream(lease);

            expect(await collectRows(stream)).toEqual([1, 2, 3]);
            expect(lease.releases).toEqual([StreamReleaseOutcome.Exhausted]);
        });

        test("a `break` mid-loop returns the connection rather than leaving the cursor open", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }, { id: 3 }], 2));
            const stream = buildStream(lease);
            const collected: number[] = [];

            for await (const row of stream)
            {
                collected.push(row.id);

                if (row.id === 2)
                {
                    break;
                }
            }

            expect(collected).toEqual([1, 2]);
            expect(lease.releases).toEqual([StreamReleaseOutcome.Returned]);
            expect(stream.isOpen).toBe(false);
        });

        test("throw() closes the stream and rethrows the consumer's own error", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }], 2));
            const stream = buildStream(lease);
            const consumerFailure = new Error("the loop body threw");

            await stream.next();

            expect(await captureRejection(() => stream.throw(consumerFailure))).toBe(consumerFailure);
            expect(lease.releases).toEqual([StreamReleaseOutcome.Returned]);
        });

        test("a second close() after the first changes nothing", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }], 2));
            const stream = buildStream(lease);

            await stream.next();
            await stream.close();
            await stream.close();

            expect(lease.releases).toEqual([StreamReleaseOutcome.Returned]);
        });
    });

    describe("failures", () => {
        test("a read rejection releases as Failed carrying that same error, and the consumer sees it", async () => {
            const readFailure = new Error("the portal is in an error state");
            const lease = new ScriptedLease(failingCursor(readFailure));
            const stream = buildStream(lease);

            expect(await captureRejection(() => stream.next())).toBe(readFailure);
            expect(lease.releases).toEqual([StreamReleaseOutcome.Failed]);
            expect(lease.releaseFailures).toEqual([readFailure]);
        });

        test("an assembly failure over a landed batch ends the stream exactly as a read failure does", async () => {
            // The rows are on the client by then, but the stream still
            // cannot finish its answer — so the connection goes back
            // through the failed path, where the lease probes it.
            const assemblyFailure = new Error("the projection has no cell for 'id'");
            const lease = new ScriptedLease(batchCursor([{ id: 1 }], 2));
            const stream = buildStream(lease, {
                assemble: async (): Promise<readonly unknown[]> => { throw assemblyFailure; },
            });

            expect(await captureRejection(() => stream.next())).toBe(assemblyFailure);
            expect(lease.releases).toEqual([StreamReleaseOutcome.Failed]);
            expect(lease.releaseFailures).toEqual([assemblyFailure]);
        });

        test("a release that fails reaches the caller who asked for the close, and the close line is still recorded", async () => {
            const releaseFailure = new Error("returning the connection failed");
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }], 2)).failReleaseWith(releaseFailure);
            const stream = buildStream(lease);

            await stream.next();

            expect(await captureRejection(() => stream.close())).toBe(releaseFailure);

            await flushTestLogger();

            expect(capturedLogs.records().some((record) => record.message.includes("Stream closed on 'primary' (returned)"))).toBe(true);
        });

        test("a lease that hands back no cursor is named as the bug it is, rather than read as an empty result", async () => {
            const lease: StreamConnectionLease = {
                acquire: async (): Promise<DriverCursor> => null as unknown as DriverCursor,
                release: async (): Promise<void> => undefined,
            };
            const stream = buildStream(lease);
            const rejection = await captureRejection(() => stream.next());

            expect((rejection as Error).message).toContain("has no cursor while open");
        });
    });

    describe("the idle watchdog", () => {
        test("a null window never arms anything — an untouched stream stays open indefinitely", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }], 2));
            const stream = buildStream(lease, { idleTimeoutMs: null });

            await stream.next();
            await new Promise((resolve) => setTimeout(resolve, 40));

            expect(lease.releases).toEqual([]);
            expect(await stream.next()).toEqual({ done: false, value: { id: 2 } });

            await stream.close();
        });

        test("the timer is unref'd, so an abandoned stream can never hold the process open", async () => {
            const timers = captureUnreffedDelays();

            try
            {
                const stream = buildStream(new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }], 2)), { idleTimeoutMs: 30 });

                await stream.next();

                expect(timers.delays).toContain(30);

                await stream.close();
            }
            finally
            {
                timers.restore();
            }
        });

        test("the window re-arms per row and every pull cancels it — a steadily-read stream outlives many windows", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }, { id: 3 }], 3));
            const stream = buildStream(lease, { idleTimeoutMs: 30 });

            for (const expectedId of [1, 2, 3])
            {
                expect(await stream.next()).toEqual({ done: false, value: { id: expectedId } });
                await new Promise((resolve) => setTimeout(resolve, 20));
            }

            // Sixty milliseconds of reading under a thirty-millisecond
            // window: only the gap BETWEEN pulls is idleness.
            expect(lease.releases).toEqual([]);
            expect(stream.isOpen).toBe(true);

            await stream.close();
        });

        test("an expiry that reaches the chain behind a pull stands down — the pull it queued behind armed the window that governs now", async () => {
            const cursor = new ScriptedCursor();
            const lease = new ScriptedLease(cursor);
            const stream = buildStream(lease, { idleTimeoutMs: 30 });
            const firstPull = stream.next();

            await settleMicrotasks();
            cursor.pendingReads[0].resolve({ rows: [{ id: 1 }], columnNames: ["id"] });
            await firstPull;

            // The second pull needs a batch, so it is on the wire while
            // the window over row 1 expires.
            const secondPull = stream.next();

            await new Promise((resolve) => setTimeout(resolve, 50));

            expect(cursor.pendingReads.length).toBe(2);
            cursor.pendingReads[1].resolve({ rows: [{ id: 2 }], columnNames: ["id"] });

            expect(await secondPull).toEqual({ done: false, value: { id: 2 } });
            expect(lease.releases).toEqual([]);
            expect(stream.isOpen).toBe(true);

            await stream.close();
        });

        test("the expiry warns with the window, the statement text and the parameter count — and releases exactly once", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }], 2));
            const stream = buildStream(lease, { idleTimeoutMs: 30 });

            await stream.next();
            await new Promise((resolve) => setTimeout(resolve, 80));

            expect(lease.releases).toEqual([StreamReleaseOutcome.IdleTimedOut]);

            await flushTestLogger();

            const [warning] = capturedLogs.records().filter((record) => record.message.includes("without a pull"));

            expect(warning.message).toContain("30ms");
            expect(warning.context).toMatchObject({
                connection: "primary",
                idleTimeoutMs: 30,
                sql: "select id from t",
                parameterCount: 0,
            });
        });

        test("a release that fails at expiry is warned about rather than escaping the timer's callback", async () => {
            const lease = new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }], 2))
                .failReleaseWith(new Error("returning the connection failed"));
            const stream = buildStream(lease, { idleTimeoutMs: 30 });

            await stream.next();
            await new Promise((resolve) => setTimeout(resolve, 80));
            await flushTestLogger();

            expect(capturedLogs.records().some(
                (record) => record.message.includes("Releasing the idle stream's connection on 'primary' failed")
            )).toBe(true);
        });
    });

    describe("the close line and the slow-stream warning", () => {
        test("the close line carries the outcome and the counts, and no statement text", async () => {
            const stream = buildStream(new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }, { id: 3 }], 2)));

            await collectRows(stream);
            await flushTestLogger();

            const [closeLine] = capturedLogs.records().filter((record) => record.message.includes("Stream closed"));

            expect(closeLine.context).toMatchObject({
                connection: "primary",
                outcome: StreamReleaseOutcome.Exhausted,
                batches: 3,
                rows: 3,
            });
            expect(closeLine.message).not.toContain("select id from t");
        });

        test("a stream open longer than the slow threshold warns, carrying the text and the parameter count", async () => {
            const stream = buildStream(new ScriptedLease(batchCursor([{ id: 1 }, { id: 2 }], 2)), { slowQueryThresholdMs: 0 });

            await stream.next();
            await new Promise((resolve) => setTimeout(resolve, 10));
            await stream.close();
            await flushTestLogger();

            const [warning] = capturedLogs.records().filter((record) => record.message.includes("Slow stream"));

            expect(warning.context).toMatchObject({ connection: "primary", sql: "select id from t", parameterCount: 0 });
        });

        test("a stream well inside the threshold warns about nothing", async () => {
            const stream = buildStream(new ScriptedLease(batchCursor([{ id: 1 }], 2)), { slowQueryThresholdMs: 10_000 });

            await collectRows(stream);
            await flushTestLogger();

            expect(capturedLogs.records().some((record) => record.message.includes("Slow stream"))).toBe(false);
        });
    });
});
