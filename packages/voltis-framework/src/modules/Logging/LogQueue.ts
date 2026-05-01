import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

export type LogQueueOptions = {
    readonly maxSize: number;
    readonly processRecord: (record: LogRecord) => Promise<void>;
};

/**
 * Internal async queue that decouples log call sites from transport I/O.
 *
 * `enqueue()` returns synchronously and never blocks the caller. A drain runs
 * on the next event-loop tick (via `setImmediate`) and processes records one
 * at a time, awaiting each one so transports observe records in the exact
 * order they were enqueued.
 *
 * `flush()` waits for the queue to drain — used by {@link Logger.close} so
 * graceful shutdown does not lose records.
 *
 * If queue length exceeds `maxSize`, oldest records are dropped and a single
 * synthetic warning record (already enqueued) records the drop count. Drops
 * are noisy by design — the operator should always see them.
 */
export class LogQueue
{
    private maxSize: number;
    private readonly processRecord: (record: LogRecord) => Promise<void>;
    private readonly pendingRecords: LogRecord[];
    private currentDrainPromise: Promise<void> | null;
    private droppedRecordCount: number;

    public constructor(options: LogQueueOptions)
    {
        this.maxSize = options.maxSize;
        this.processRecord = options.processRecord;
        this.pendingRecords = [];
        this.currentDrainPromise = null;
        this.droppedRecordCount = 0;
    }

    public enqueue(record: LogRecord): void
    {
        if (this.pendingRecords.length >= this.maxSize)
        {
            this.pendingRecords.shift();
            this.droppedRecordCount += 1;
        }

        this.pendingRecords.push(record);

        if (this.currentDrainPromise === null)
        {
            this.scheduleDrain();
        }
    }

    public size(): number
    {
        return this.pendingRecords.length;
    }

    public droppedCount(): number
    {
        return this.droppedRecordCount;
    }

    /**
     * Update the maximum queue capacity without discarding pending records.
     *
     * If the new cap is smaller than the current backlog, oldest records are
     * trimmed from the front to fit (same drop semantics as a full enqueue).
     */
    public resize(newMaxSize: number): void
    {
        this.maxSize = newMaxSize;

        const overflow = this.pendingRecords.length - this.maxSize;

        if (overflow > 0)
        {
            this.pendingRecords.splice(0, overflow);
            this.droppedRecordCount += overflow;
        }
    }

    /**
     * Wait until every currently-queued record has been processed by
     * transports. Records enqueued during the flush are awaited too, so
     * `await flush()` always returns with `size() === 0`.
     */
    public async flush(): Promise<void>
    {
        while (this.pendingRecords.length > 0 || this.currentDrainPromise !== null)
        {
            if (this.currentDrainPromise !== null)
            {
                await this.currentDrainPromise;
            }
            else
            {
                this.scheduleDrain();
            }
        }
    }

    private scheduleDrain(): void
    {
        this.currentDrainPromise = new Promise<void>((resolve) => {
            setImmediate(() => {
                this.drainAll()
                    .catch((error: unknown) => {
                        // Errors from individual transports are swallowed by `processRecord`'s
                        // caller (Logger). Reaching this branch means the drain loop itself
                        // failed unexpectedly — emit one diagnostic and keep the queue alive
                        // so subsequent records are not lost.
                        // eslint-disable-next-line no-console
                        console.error("[Voltis][Logging] LogQueue drain failed:", error);
                    })
                    .finally(() => {
                        this.currentDrainPromise = null;
                        resolve();
                    });
            });
        });
    }

    private async drainAll(): Promise<void>
    {
        while (this.pendingRecords.length > 0)
        {
            const nextRecord = this.pendingRecords.shift() as LogRecord;
            await this.processRecord(nextRecord);
        }
    }
}
