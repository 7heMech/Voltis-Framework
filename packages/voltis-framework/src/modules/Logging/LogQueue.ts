import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

export type LogQueueOptions<QueuedRecord = LogRecord> = {
    readonly maxSize: number;
    readonly processRecord: (record: QueuedRecord) => Promise<void>;
    /**
     * Called once per drain cycle when at least one record was dropped due to
     * queue overflow. Receives the number dropped this cycle and the lifetime
     * total. It runs after the cycle's last record, with the queue empty, so
     * a record it queues is processed by the next cycle.
     */
    readonly onOverflow?: (droppedThisCycle: number, totalDropped: number) => void;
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
 * If queue length exceeds `maxSize`, the oldest pending record is dropped to
 * make room. After each drain cycle, if any records were dropped during that
 * cycle a single `console.error` diagnostic is emitted with the drop count and
 * a hint to increase `queue.maxSize`. One diagnostic per drain cycle means a
 * burst of drops produces one visible message rather than flooding stderr.
 * Drops are noisy by design — the operator should always see them.
 *
 * `QueuedRecord` is what the queue holds for each record: the record
 * itself, or the record with whatever its owner needs to process it.
 */
export class LogQueue<QueuedRecord = LogRecord>
{
    private maxSize: number;
    private readonly processRecord: (record: QueuedRecord) => Promise<void>;
    private readonly onOverflow: ((droppedThisCycle: number, totalDropped: number) => void) | undefined;
    private readonly pendingRecords: QueuedRecord[];
    private currentDrainPromise: Promise<void> | null;
    private droppedRecordCount: number;
    private droppedSinceLastDrain: number;

    public constructor(options: LogQueueOptions<QueuedRecord>)
    {
        this.maxSize = options.maxSize;
        this.processRecord = options.processRecord;
        this.onOverflow = options.onOverflow;
        this.pendingRecords = [];
        this.currentDrainPromise = null;
        this.droppedRecordCount = 0;
        this.droppedSinceLastDrain = 0;
    }

    public enqueue(record: QueuedRecord): void
    {
        if (this.pendingRecords.length >= this.maxSize)
        {
            this.pendingRecords.shift();
            this.droppedRecordCount += 1;
            this.droppedSinceLastDrain += 1;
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
            this.droppedSinceLastDrain += overflow;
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
                        // eslint-disable-next-line no-console -- the logger cannot log its own failure through itself
                        console.error("[Voltis][Logging] LogQueue drain failed:", error);
                    })
                    .finally(() => {
                        this.currentDrainPromise = null;

                        // A record queued after the drain's last look at
                        // the queue, and before this line, found a drain
                        // still running and scheduled none.
                        if (this.pendingRecords.length > 0)
                        {
                            this.scheduleDrain();
                        }

                        resolve();
                    });
            });
        });
    }

    private async drainAll(): Promise<void>
    {
        while (this.pendingRecords.length > 0)
        {
            const nextRecord = this.pendingRecords.shift() as QueuedRecord;
            await this.processRecord(nextRecord);
        }

        if (this.droppedSinceLastDrain > 0)
        {
            const droppedThisCycle = this.droppedSinceLastDrain;
            this.droppedSinceLastDrain = 0;

            if (this.onOverflow !== undefined)
            {
                this.onOverflow(droppedThisCycle, this.droppedRecordCount);
            }
            else
            {
                // eslint-disable-next-line no-console -- with no overflow handler given, the queue cannot log its own dropped records through itself
                console.error(
                    `[Voltis][Logging] Queue overflow: ${droppedThisCycle} record(s) dropped ` +
                    `(${this.droppedRecordCount} total). ` +
                    "Increase queue.maxSize in config/logging.ts to prevent data loss."
                );
            }
        }
    }
}
