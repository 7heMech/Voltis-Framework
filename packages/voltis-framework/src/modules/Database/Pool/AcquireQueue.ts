import type { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { PooledConnection } from "@voltis/modules/Database/Pool/PooledConnection";

/**
 * The settle functions of one waiting `acquire()` promise.
 * `rejectAcquire` is typed as the platform's promise rejection accepts
 * — the queue itself always rejects with the module's own errors.
 */
export type AcquireWaiter = {
    readonly resolveAcquire: (connection: PooledConnection) => void;
    readonly rejectAcquire: (error: unknown) => void;
};

type QueuedAcquireWaiter = AcquireWaiter & {
    readonly timeoutTimer: ReturnType<typeof setTimeout>;
};

/**
 * The pool's FIFO waiting line. Each waiter carries its acquire
 * promise's settle functions plus one timeout timer: the timer fires
 * the waiter out of the queue with the pool-built timeout error — the
 * snapshot is taken while the timing-out caller still counts itself
 * among the waiting — and being served or rejected always disarms the
 * timer.
 */
export class AcquireQueue
{
    private readonly waiters: QueuedAcquireWaiter[] = [];

    public get waitingCount(): number
    {
        return this.waiters.length;
    }

    public enqueue(waiter: AcquireWaiter, timeoutMs: number, buildTimeoutError: () => DatabaseError): void
    {
        const queuedWaiter: QueuedAcquireWaiter = {
            resolveAcquire: waiter.resolveAcquire,
            rejectAcquire: waiter.rejectAcquire,
            timeoutTimer: setTimeout(() =>
            {
                const timeoutError = buildTimeoutError();
                this.removeWaiter(queuedWaiter);
                waiter.rejectAcquire(timeoutError);
            }, timeoutMs),
        };

        this.waiters.push(queuedWaiter);
    }

    /** The next waiter in arrival order, its timeout disarmed — or null. */
    public takeNextWaiter(): AcquireWaiter | null
    {
        const nextWaiter = this.waiters.shift();

        if (nextWaiter === undefined)
        {
            return null;
        }

        clearTimeout(nextWaiter.timeoutTimer);

        return { resolveAcquire: nextWaiter.resolveAcquire, rejectAcquire: nextWaiter.rejectAcquire };
    }

    /** Rejects every waiter (drain) and reports how many were turned away. */
    public rejectAllWaiters(buildRejectionError: () => DatabaseError): number
    {
        const rejectedCount = this.waiters.length;

        for (const waiter of this.waiters.splice(0))
        {
            clearTimeout(waiter.timeoutTimer);
            waiter.rejectAcquire(buildRejectionError());
        }

        return rejectedCount;
    }

    private removeWaiter(waiterToRemove: QueuedAcquireWaiter): void
    {
        const waiterIndex = this.waiters.indexOf(waiterToRemove);

        if (waiterIndex !== -1)
        {
            this.waiters.splice(waiterIndex, 1);
        }
    }
}
