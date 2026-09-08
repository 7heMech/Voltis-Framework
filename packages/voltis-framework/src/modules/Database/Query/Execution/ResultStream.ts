import { StreamIdleTimeoutError } from "@voltis/modules/Database/Errors/StreamIdleTimeoutError";
import { StreamReleaseOutcome } from "@voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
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
        const pull = this.pullChain.then(() => this.pull(), () => this.pull());

        this.pullChain = pull.then(() => undefined, () => undefined);

        return pull;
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

    /** Close the cursor and release the connection; a stream never opened releases nothing. Idempotent. */
    public async close(): Promise<void>
    {
        await this.settle(StreamReleaseOutcome.Returned, null);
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
        this.bufferedRows = [];
        this.bufferIndex = 0;
        this.isExhausted = false;
    }

    private async pull(): Promise<IteratorResult<Row>>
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

        if (this.phase === "created")
        {
            await this.open();
        }

        if (this.bufferIndex >= this.bufferedRows.length && this.isExhausted === false)
        {
            await this.readBatch();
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

        try
        {
            const batch = await this.cursor.read();

            this.batchCount += 1;
            this.rowCount += batch.rows.length;
            this.bufferedRows = await this.assembler.assemble({ rows: batch.rows, columnNames: batch.columnNames, affectedCount: null }, this.projection);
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
     * here; the consumer learns from its next pull.
     */
    private async expireForIdleness(): Promise<void>
    {
        if (this.phase !== "open")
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
                    error: releaseFailure instanceof Error ? releaseFailure.message : String(releaseFailure),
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
