import { StreamIdleTimeoutError } from "@voltis/modules/Database/Errors/StreamIdleTimeoutError";
import { StreamReleaseOutcome } from "@voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DriverCursor } from "@voltis/modules/Database/Types/DriverCursor";
import type { OpenStream } from "@voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { ProjectionMap } from "@voltis/modules/Database/Query/Execution/ProjectionMap";
import type { RowAssembler } from "@voltis/modules/Database/Query/Execution/RowAssembler";
import type { StatementDescription } from "@voltis/modules/Database/Query/Execution/Types/StatementDescription";
import type { StreamConnectionLease } from "@voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";

export type ResultStreamDependencies = {
    readonly lease: StreamConnectionLease;
    readonly projection: ProjectionMap;
    readonly assembler: RowAssembler;
    readonly connectionName: string;
    readonly statementDescription: StatementDescription;
    readonly idleTimeoutMs: number | null;
    readonly slowQueryThresholdMs: number | null;
};

type StreamPhase = "created" | "open" | "closed";

/**
 * What `stream()` returns: one server-side cursor over one statement,
 * pulled a batch at a time and handed out a row at a time. LAZY —
 * nothing touches a socket until the first `next()`, which acquires
 * the connection through the lease and opens the cursor; the
 * connection is released when the cursor is exhausted, when the
 * consumer stops early (`for await` + `break`, `return()`, a `throw`
 * in the loop body, or `close()`), or when a read fails. The lease
 * decides whether a failed connection goes back to its pool or out
 * for eviction. A stream iterates once.
 *
 * The idle watchdog: with a window set, one unref'd timer per open
 * stream is armed after every row handed out and cleared at the next
 * pull; a window that passes with no pull closes the cursor, releases
 * the connection, warns (text and count), and makes the next pull
 * reject with `StreamIdleTimeoutError`. It holds nothing open and
 * never keeps the process alive.
 *
 * EVERY unit of cursor work is serialised on one chain — the pulls,
 * the close that ends them, and the idle watchdog's expiry alike. A
 * release must never overlap a read still on the socket: outside a
 * transaction it would hand the next waiter a connection with a live
 * portal on it, and the release itself would race an unfinished
 * exchange. Inside a transaction the session queue serialises the
 * cursor's own work, but the stream's release is the stream's, so the
 * invariant lives HERE, where both leases inherit it rather than
 * each implementing it. It is also what makes settling single-flight:
 * every `settle()` call site runs on the chain, so no two can overlap.
 */
export class ResultStream<Row extends object> implements AsyncIterable<Row>, AsyncIterator<Row>, OpenStream
{
    public readonly connectionName: string;
    public readonly statementDescription: StatementDescription;

    private readonly lease: StreamConnectionLease;
    private readonly projection: ProjectionMap;
    private readonly assembler: RowAssembler;
    private readonly idleTimeoutMs: number | null;
    private readonly slowQueryThresholdMs: number | null;

    private phase: StreamPhase = "created";
    private cursor: DriverCursor | null = null;
    private bufferedRows: readonly DatabaseRow[] = [];
    private bufferIndex = 0;
    private isExhausted = false;
    private pullChain: Promise<unknown> = Promise.resolve();

    /**
     * Bumped whenever the rows this stream is holding stop being part
     * of an answer it can finish — a settle, or a transaction taking
     * its cursor away. A pull captures it before its awaits and
     * re-reads it after, so a batch that arrives into a stream that
     * moved on underneath it is discarded rather than handed out.
     */
    private generation = 0;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private wasClosedByIdleTimeout = false;
    private openedAtMonotonicMs: number | null = null;
    private batchCount = 0;
    private rowCount = 0;

    public constructor(dependencies: ResultStreamDependencies)
    {
        this.lease = dependencies.lease;
        this.projection = dependencies.projection;
        this.assembler = dependencies.assembler;
        this.connectionName = dependencies.connectionName;
        this.statementDescription = dependencies.statementDescription;
        this.idleTimeoutMs = dependencies.idleTimeoutMs;
        this.slowQueryThresholdMs = dependencies.slowQueryThresholdMs;
    }

    public get isOpen(): boolean
    {
        return this.phase === "open";
    }

    public [Symbol.asyncIterator](): AsyncIterator<Row>
    {
        return this;
    }

    /** Pulls are serialised: two overlapping `next()` calls resolve in order over one cursor. */
    public next(): Promise<IteratorResult<Row>>
    {
        return this.enqueue(() => this.pull());
    }

    /**
     * Queue one unit of cursor work behind whatever is already in
     * flight. A failed unit does not break the chain — the next unit
     * runs either way, and learns what happened from the stream's own
     * state rather than from its predecessor's outcome.
     */
    private enqueue<ResultType>(work: () => Promise<ResultType>): Promise<ResultType>
    {
        const queued = this.pullChain.then(work, work);

        this.pullChain = queued.then(() => undefined, () => undefined);

        return queued;
    }

    /** The consumer stopped early — what `for await` calls on `break`, `return` and a thrown loop body. */
    public async return(): Promise<IteratorResult<Row>>
    {
        await this.close();

        return { done: true, value: undefined };
    }

    public async throw(error: unknown): Promise<IteratorResult<Row>>
    {
        await this.close();

        throw error;
    }

    /**
     * Close the cursor and release the connection; a stream never
     * opened releases nothing. Idempotent, and QUEUED behind whatever
     * pull is in flight — a release that overtook a read would return
     * a connection whose socket still carries an unfinished exchange.
     * So a `close()` during a pull resolves when that pull is done,
     * which is what `for await` + `break`, a cancel-by-timeout, and
     * the request-settlement leak net all rely on.
     */
    public async close(): Promise<void>
    {
        await this.enqueue(() => this.settle(StreamReleaseOutcome.Returned, null));
    }

    /**
     * The cursor is gone and the buffered rows go with it — see
     * {@link OpenStream.dropFetchedRows}. Deliberately NOT a close:
     * the connection belongs to the transaction whose control
     * statement ended the stream, and the next pull is what carries
     * that transaction's own answer back to the consumer.
     */
    public dropFetchedRows(): void
    {
        // Before the first pull completes there is no cursor to lose
        // and nothing fetched to drop; a control statement racing the
        // open must not make the first batch look stale.
        if (this.phase !== "open")
        {
            return;
        }

        this.generation += 1;
        this.bufferedRows = [];
        this.bufferIndex = 0;
        this.isExhausted = false;
    }

    /**
     * One pull, re-attempted when the stream moves underneath it. Each
     * attempt re-reads the stream's state from the top, so a mutation
     * that landed during an await is met by the guards rather than
     * papered over: a settled stream ends, and a cursor a transaction
     * took away sends the next read back to the session, whose own
     * settled and aborted guards answer. Only a mutation continues the
     * loop, and each mutation moves the stream closer to a terminal
     * state, so it cannot spin.
     */
    private async pull(): Promise<IteratorResult<Row>>
    {
        for (;;)
        {
            this.clearIdleTimer();

            if (this.wasClosedByIdleTimeout)
            {
                // The window is non-null by construction: the timer that set
                // this flag only exists under a window.
                throw new StreamIdleTimeoutError(this.idleTimeoutMs ?? 0, this.statementDescription);
            }

            if (this.phase === "closed")
            {
                return { done: true, value: undefined };
            }

            const generationAtEntry = this.generation;

            if (this.phase === "created")
            {
                await this.open();
            }

            if (this.bufferIndex >= this.bufferedRows.length && this.isExhausted === false)
            {
                await this.readBatch();
            }

            // The stream moved on while this attempt was awaiting — its
            // transaction dropped the fetched rows, so `readBatch()` let
            // the batch it was carrying fall. Starting the attempt again
            // is what sends the next read to the cursor that is gone,
            // where the session's own guards answer.
            if (this.generation !== generationAtEntry)
            {
                continue;
            }

            if (this.bufferIndex < this.bufferedRows.length)
            {
                const row = this.bufferedRows[this.bufferIndex];

                this.bufferIndex += 1;
                this.armIdleTimer();

                return { done: false, value: row as unknown as Row };
            }

            await this.settle(StreamReleaseOutcome.Exhausted, null);

            return { done: true, value: undefined };
        }
    }

    private async open(): Promise<void>
    {
        try
        {
            this.cursor = await this.lease.acquire(this);
        }
        catch (acquireFailure)
        {
            // The lease released whatever it acquired before rejecting;
            // the stream holds nothing and is spent.
            this.phase = "closed";
            throw acquireFailure;
        }

        this.phase = "open";
        this.openedAtMonotonicMs = performance.now();
        log().channel("Database").debug(
            `Stream opened on '${this.connectionName}'.`,
            { connection: this.connectionName }
        );
    }

    private async readBatch(): Promise<void>
    {
        if (this.cursor === null)
        {
            throw new Error("ResultStream has no cursor while open — the lease must hand one back from acquire().");
        }

        const generationAtRead = this.generation;

        try
        {
            const batch = await this.cursor.read();
            const assembledRows = await this.assembler.assemble(
                { rows: batch.rows, columnNames: batch.columnNames, affectedCount: null },
                this.projection
            );

            // The stream moved on while the read was on the wire: the
            // batch belongs to a cursor a transaction took away, so it
            // never reaches the buffer — `pull()` re-reads, and the
            // session answers for the cursor that is gone.
            if (this.generation !== generationAtRead)
            {
                return;
            }

            this.batchCount += 1;
            this.rowCount += batch.rows.length;
            this.bufferedRows = assembledRows;
            this.bufferIndex = 0;
            this.isExhausted = batch.rows.length === 0;
        }
        catch (readFailure)
        {
            await this.settle(StreamReleaseOutcome.Failed, readFailure);
            throw readFailure;
        }
    }

    private async settle(outcome: StreamReleaseOutcome, failure: unknown): Promise<void>
    {
        if (this.phase === "closed")
        {
            return;
        }

        const wasOpen = this.phase === "open";

        this.generation += 1;
        this.phase = "closed";
        this.clearIdleTimer();
        this.bufferedRows = [];

        if (wasOpen === false)
        {
            return;
        }

        try
        {
            await this.lease.release(outcome, failure);
        }
        finally
        {
            this.reportClosed(outcome);
        }
    }

    private armIdleTimer(): void
    {
        if (this.idleTimeoutMs === null)
        {
            return;
        }

        this.idleTimer = setTimeout(() =>
        {
            this.idleTimer = null;
            void this.expireForIdleness();
        }, this.idleTimeoutMs);
        this.idleTimer.unref();
    }

    private clearIdleTimer(): void
    {
        if (this.idleTimer !== null)
        {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    /**
     * The watchdog fired between pulls: the consumer holds a
     * connection it has stopped reading from. Closed and released
     * here — on the chain, like every other release — and the consumer
     * learns from its next pull.
     */
    private async expireForIdleness(): Promise<void>
    {
        await this.enqueue(() => this.expireIfStillIdle());
    }

    private async expireIfStillIdle(): Promise<void>
    {
        // A pull ran while this expiry waited its turn on the chain, so
        // the stream is not idle after all — and that pull armed the
        // window that governs it now.
        if (this.phase !== "open" || this.idleTimer !== null)
        {
            return;
        }

        this.wasClosedByIdleTimeout = true;
        log().channel("Database").warn(
            `A stream on '${this.connectionName}' went ${this.idleTimeoutMs}ms without a pull — its cursor is ` +
            `closed and its connection released; the next pull fails with StreamIdleTimeoutError.`,
            {
                connection: this.connectionName,
                idleTimeoutMs: this.idleTimeoutMs,
                sql: this.statementDescription.sql,
                parameterCount: this.statementDescription.parameterCount,
            }
        );

        try
        {
            await this.settle(StreamReleaseOutcome.IdleTimedOut, null);
        }
        catch (releaseFailure)
        {
            log().channel("Database").warn(
                `Releasing the idle stream's connection on '${this.connectionName}' failed — its pool heals independently.`,
                {
                    connection: this.connectionName,
                    error: ThrownValueDescriber.messageOf(releaseFailure),
                }
            );
        }
    }

    /** The close line (batches, rows, span — no text) and the slow-stream warn (text and count, the slow-query rules). */
    private reportClosed(outcome: StreamReleaseOutcome): void
    {
        const durationMs = this.openedAtMonotonicMs === null ? 0 : Math.round(performance.now() - this.openedAtMonotonicMs);

        log().channel("Database").debug(
            `Stream closed on '${this.connectionName}' (${outcome}) — ${this.batchCount} batch(es), ${this.rowCount} row(s), ${durationMs}ms.`,
            { connection: this.connectionName, outcome, batches: this.batchCount, rows: this.rowCount, durationMs }
        );

        if (this.slowQueryThresholdMs === null || durationMs <= this.slowQueryThresholdMs)
        {
            return;
        }

        log().channel("Database").warn(
            `Slow stream on '${this.connectionName}': ${durationMs}ms open (threshold ${this.slowQueryThresholdMs}ms).`,
            {
                connection: this.connectionName,
                durationMs,
                batches: this.batchCount,
                rows: this.rowCount,
                sql: this.statementDescription.sql,
                parameterCount: this.statementDescription.parameterCount,
            }
        );
    }
}
