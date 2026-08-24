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

/**
 * A waiter taken out of the queue for service. Taking a waiter disarms
 * its queue timer, so the deadline travels WITH it: any work done on
 * the waiter's behalf after it is taken — a replacement creation —
 * races the remainder of this same window (monotonic, the pool clock's
 * domain), never a fresh one. `acquireTimeoutMs` stays the one real
 * ceiling on an acquire from enqueue to hand-out.
 */
export type ServedAcquireWaiter = AcquireWaiter & {
    readonly deadlineAtMonotonicMs: number;
};

type QueuedAcquireWaiter = ServedAcquireWaiter & {
    readonly timeoutTimer: ReturnType<typeof setTimeout>;
};

/**
 * One waiter's timing: the timer duration that arms its queue timeout,
 * and the monotonic deadline that same duration lands on — recorded so
 * the deadline survives the timer being disarmed at service time.
 */
export type AcquireBudget = {
    readonly timeoutMs: number;
    readonly deadlineAtMonotonicMs: number;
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

    public enqueue(waiter: AcquireWaiter, budget: AcquireBudget, buildTimeoutError: () => DatabaseError): void
    {
        const queuedWaiter: QueuedAcquireWaiter = {
            resolveAcquire: waiter.resolveAcquire,
            rejectAcquire: waiter.rejectAcquire,
            deadlineAtMonotonicMs: budget.deadlineAtMonotonicMs,
            timeoutTimer: setTimeout(() =>
            {
                const timeoutError = buildTimeoutError();
                this.removeWaiter(queuedWaiter);
                waiter.rejectAcquire(timeoutError);
            }, budget.timeoutMs),
        };

        this.waiters.push(queuedWaiter);
    }

    /**
     * The next waiter in arrival order, its timeout disarmed and its
     * original deadline attached — or null.
     */
    public takeNextWaiter(): ServedAcquireWaiter | null
    {
        const nextWaiter = this.waiters.shift();

        if (nextWaiter === undefined)
        {
            return null;
        }

        clearTimeout(nextWaiter.timeoutTimer);

        return {
            resolveAcquire: nextWaiter.resolveAcquire,
            rejectAcquire: nextWaiter.rejectAcquire,
            deadlineAtMonotonicMs: nextWaiter.deadlineAtMonotonicMs,
        };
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
