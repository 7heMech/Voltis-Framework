import { AcquireQueue } from "@voltis/modules/Database/Pool/AcquireQueue";
import { ConnectionAcquireTimeoutError } from "@voltis/modules/Database/Errors/ConnectionAcquireTimeoutError";
import { PoolClosedError } from "@voltis/modules/Database/Errors/PoolClosedError";
import { PooledConnection } from "@voltis/modules/Database/Pool/PooledConnection";
import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";
import type { AcquireWaiter } from "@voltis/modules/Database/Pool/AcquireQueue";
import type { ConnectionFactory } from "@voltis/modules/Database/Types/ConnectionFactory";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { PoolDrainResult } from "@voltis/modules/Database/Types/PoolDrainResult";
import type { PoolStats } from "@voltis/modules/Database/Types/PoolStats";
import type { ResolvedPoolConfig } from "@voltis/modules/Database/Types/ResolvedPoolConfig";

export type ConnectionPoolOptions = {
    /**
     * Test seam only: overrides the monotonic clock so age, idle, and
     * lifetime behaviour is observable without waiting out real time.
     * Production callers never pass it — the pool reads
     * `performance.now()`.
     */
    readonly monotonicNowMs?: () => number;

    /**
     * Test seam only: overrides the reaper cadence so retirement and
     * backfill are observable without waiting out the production
     * interval. Production callers never pass it —
     * {@link ConnectionPool.REAPER_INTERVAL_MS} is the contract.
     */
    readonly reaperIntervalMs?: number;
};

/**
 * One pool of physical connections for one side of one configured
 * connection entry — fully framework-owned: the driver beneath it
 * never pools, never retries, never heals.
 *
 * HEALING happens here, and only at boundaries the pool controls: a
 * dead or lifetime-expired connection encountered at acquire or
 * release is destroyed and replaced, never handed out — and in-flight
 * work is never interrupted by pool policy. Long-idle connections get
 * a validation ping at checkout to close the half-open-socket window
 * (laptop sleep, dropped firewalls) that death events cannot see.
 *
 * Construction opens no sockets: connections are created on demand
 * under `max`, callers past `max` wait in a FIFO queue bounded by
 * `acquireTimeoutMs`, and `min` is satisfied lazily — after first
 * use, the reaper backfills to `min` and keeps it there. ONE unref'd
 * reaper interval per pool (started on first use, never keeping the
 * process alive) retires idle connections beyond `idleTimeoutSeconds`
 * down to `min` and lifetime-expired idles unconditionally,
 * backfilling what retirement took below `min`.
 *
 * The CREATING stage lives on the pool as a counter — a
 * `PooledConnection` wrapper exists only once a physical connection
 * does, and `size` counts owned connections (`idle + inUse`), never
 * pending creations.
 *
 * Failures with no waiting caller — reaper backfill creations, close
 * failures during retirement — are never swallowed: they go to the
 * required `reportMaintenanceFailure` callback, which the owning
 * layer wires into its logging.
 *
 * Time is monotonic throughout (`performance.now()` domain): ages,
 * idle spans, and waits must never jump with wall-clock adjustments.
 */
export class ConnectionPool
{
    /**
     * Reaper cadence. The sweep only retires idle connections and
     * backfills `min` — nothing waits on a tick — so the cadence
     * trades retirement promptness against wake-up churn.
     */
    public static readonly REAPER_INTERVAL_MS: number = 10_000;

    private readonly idleConnections: PooledConnection[] = [];
    private readonly inUseConnections = new Set<PooledConnection>();
    private readonly acquireQueue = new AcquireQueue();
    private readonly monotonicNowMs: () => number;
    private readonly reaperIntervalMs: number;

    private creatingCount = 0;
    private acquiredTotal = 0;
    private createdTotal = 0;
    private evictedTotal = 0;
    private hasServedFirstUse = false;
    private hasBeenDrained = false;
    private isSweepInFlight = false;
    private reaperTimer: ReturnType<typeof setInterval> | null = null;
    private notifyAllInUseReleased: (() => void) | null = null;

    public constructor(
        private readonly connectionName: string,
        private readonly side: ConnectionSide,
        private readonly poolConfig: ResolvedPoolConfig,
        private readonly createDriverConnection: ConnectionFactory,
        private readonly reportMaintenanceFailure: (failure: unknown) => void,
        options?: ConnectionPoolOptions
    )
    {
        this.monotonicNowMs = options?.monotonicNowMs ?? ((): number => performance.now());
        this.reaperIntervalMs = options?.reaperIntervalMs ?? ConnectionPool.REAPER_INTERVAL_MS;
    }

    /**
     * Checkout: a healthy idle connection if one survives the
     * boundary checks (death, lifetime, validation ping), else a
     * fresh connection under `max`, else a FIFO wait bounded by
     * `acquireTimeoutMs`.
     */
    public async acquire(): Promise<PooledConnection>
    {
        if (this.hasBeenDrained)
        {
            throw new PoolClosedError(this.connectionName, this.side);
        }

        this.hasServedFirstUse = true;
        this.startReaperIfNotRunning();

        const reusableConnection = await this.takeHealthyIdleConnection();

        if (reusableConnection !== null)
        {
            return this.handOutConnection(reusableConnection);
        }

        if (this.currentSize() + this.creatingCount < this.poolConfig.max)
        {
            return await this.createConnectionForCaller();
        }

        // At `max` with nothing reusable to hand out: the caller parks
        // here on a promise this method never settles itself. The
        // resolve/reject handles go into the FIFO queue, so whoever
        // frees capacity next settles them — `release()` hands over a
        // healthy returning connection, or the post-eviction
        // replacement creation resolves/rejects the waiter it is
        // attributed to. If neither arrives within `acquireTimeoutMs`,
        // the queue's own timer rejects with
        // `ConnectionAcquireTimeoutError` instead of waiting forever.
        return await new Promise<PooledConnection>((resolveAcquire, rejectAcquire) =>
        {
            this.acquireQueue.enqueue(
                { resolveAcquire, rejectAcquire },
                this.poolConfig.acquireTimeoutMs,
                () => this.buildAcquireTimeoutError()
            );
        });
    }

    /**
     * Check-in. Idempotent: releasing a connection that is not
     * checked out is a no-op, so error paths can release in a
     * `finally` without double-release bookkeeping. Death or lifetime
     * expiry discovered here destroys the connection and starts a
     * replacement for the next waiter; a healthy return goes to the
     * queue's head, or parks idle.
     */
    public async release(connectionToRelease: PooledConnection): Promise<void>
    {
        const wasInUse = this.inUseConnections.delete(connectionToRelease);

        if (wasInUse === false)
        {
            return;
        }

        if (this.hasBeenDrained)
        {
            await this.closeConnection(connectionToRelease);
            this.settleDrainWaitIfAllReleased();
            return;
        }

        const isExpired =
            connectionToRelease.state === PooledConnectionState.Dead
            || connectionToRelease.ageSeconds(this.monotonicNowMs()) > this.poolConfig.maxLifetimeSeconds;

        if (isExpired)
        {
            await this.destroyEvictedConnection(connectionToRelease);
            this.startReplacementForNextWaiter();
            return;
        }

        const nextWaiter = this.acquireQueue.takeNextWaiter();

        if (nextWaiter !== null)
        {
            nextWaiter.resolveAcquire(this.handOutConnection(connectionToRelease));
            return;
        }

        connectionToRelease.markIdle(this.monotonicNowMs());
        this.idleConnections.push(connectionToRelease);
    }

    /**
     * Shutdown: new acquires fail with `PoolClosedError`, every
     * waiter is rejected, idle connections close now, and in-use
     * connections get `inUseGraceMs` to come home (each closing as it
     * is released) before the survivors are force-closed. Idempotent
     * — a second drain reports zeros.
     */
    public async drain(inUseGraceMs: number): Promise<PoolDrainResult>
    {
        if (this.hasBeenDrained)
        {
            return { rejectedWaiterCount: 0, forceClosedCount: 0 };
        }

        this.hasBeenDrained = true;
        this.stopReaper();

        const rejectedWaiterCount = this.acquireQueue.rejectAllWaiters(
            () => new PoolClosedError(this.connectionName, this.side)
        );

        for (const idleConnection of this.idleConnections.splice(0))
        {
            await this.closeConnection(idleConnection);
        }

        await this.waitForInUseConnections(inUseGraceMs);

        let forceClosedCount = 0;

        for (const survivingConnection of [...this.inUseConnections])
        {
            this.inUseConnections.delete(survivingConnection);
            await this.closeConnection(survivingConnection);
            forceClosedCount += 1;
        }

        return { rejectedWaiterCount, forceClosedCount };
    }

    public stats(): PoolStats
    {
        return {
            size: this.currentSize(),
            idle: this.idleConnections.length,
            inUse: this.inUseConnections.size,
            waiting: this.acquireQueue.waitingCount,
            acquiredTotal: this.acquiredTotal,
            createdTotal: this.createdTotal,
            evictedTotal: this.evictedTotal,
        };
    }

    /**
     * Walks the idle set from the hand-out end (most recently
     * released first — warm reuse; the cold tail is what idle
     * retirement shrinks). Every candidate popped is exclusively
     * this caller's: dead and lifetime-expired ones are destroyed and
     * the walk continues; a long-idle one must survive a validation
     * ping to be handed out.
     */
    private async takeHealthyIdleConnection(): Promise<PooledConnection | null>
    {
        let candidate = this.idleConnections.pop();

        while (candidate !== undefined)
        {
            const nowMonotonicMs = this.monotonicNowMs();

            const isExpired =
                candidate.state === PooledConnectionState.Dead
                || candidate.ageSeconds(nowMonotonicMs) > this.poolConfig.maxLifetimeSeconds;

            if (isExpired)
            {
                await this.destroyEvictedConnection(candidate);
                candidate = this.idleConnections.pop();
                continue;
            }

            // Only a long-idle candidate pays for a ping. One released
            // moments ago was proven alive by the work that just ran on
            // it, so a round-trip here would tax every warm checkout for
            // no signal. Past the threshold the socket may be half-open
            // — peer reset, NAT or firewall idle eviction, laptop sleep
            // — which arrives with no death event, so the connection
            // still reads healthy and only a round-trip can tell.
            if (candidate.idleSeconds(nowMonotonicMs) > this.poolConfig.validatePingAfterIdleSeconds)
            {
                const hasSurvivedPing = await this.validateWithPing(candidate);

                if (hasSurvivedPing === false)
                {
                    await this.destroyEvictedConnection(candidate);
                    candidate = this.idleConnections.pop();
                    continue;
                }
            }

            return candidate;
        }

        return null;
    }

    /**
     * The half-open-socket probe. A failed ping is expected pool
     * maintenance (the connection gets destroyed), but the failure
     * itself is still reported — a pattern of ping deaths is
     * actionable operations signal.
     */
    private async validateWithPing(candidate: PooledConnection): Promise<boolean>
    {
        try
        {
            await candidate.driverConnection.ping();

            return true;
        }
        catch (pingFailure)
        {
            this.reportMaintenanceFailure(pingFailure);

            return false;
        }
    }

    private handOutConnection(connection: PooledConnection): PooledConnection
    {
        connection.markInUse();
        this.inUseConnections.add(connection);
        this.acquiredTotal += 1;

        return connection;
    }

    private async createConnectionForCaller(): Promise<PooledConnection>
    {
        const newConnection = await this.createPhysicalConnection();

        if (this.hasBeenDrained)
        {
            await this.closeConnection(newConnection);
            throw new PoolClosedError(this.connectionName, this.side);
        }

        return this.handOutConnection(newConnection);
    }

    /**
     * Creation failures propagate to the caller as the driver's
     * translated `ConnectionFailedError` — the acquire that needed
     * the connection is the failure's owner.
     */
    private async createPhysicalConnection(): Promise<PooledConnection>
    {
        this.creatingCount += 1;

        try
        {
            const driverConnection = await this.createDriverConnection();
            const pooledConnection = new PooledConnection(driverConnection, this.monotonicNowMs());
            this.createdTotal += 1;

            return pooledConnection;
        }
        finally
        {
            this.creatingCount -= 1;
        }
    }

    /**
     * After an eviction freed capacity: the next waiter (if any) gets
     * a replacement creation attributed to it — success hands over,
     * failure rejects that waiter, so the outcome always has an
     * owner. Taking the waiter disarms its queue timeout; from here
     * the creation's own settling is what answers it. The floated
     * promise is safe: every path inside settles the waiter and the
     * method never rejects.
     */
    private startReplacementForNextWaiter(): void
    {
        if (this.currentSize() + this.creatingCount >= this.poolConfig.max)
        {
            return;
        }

        const nextWaiter = this.acquireQueue.takeNextWaiter();

        if (nextWaiter === null)
        {
            return;
        }

        void this.createReplacementForWaiter(nextWaiter);
    }

    private async createReplacementForWaiter(waiter: AcquireWaiter): Promise<void>
    {
        try
        {
            const newConnection = await this.createPhysicalConnection();

            if (this.hasBeenDrained)
            {
                await this.closeConnection(newConnection);
                waiter.rejectAcquire(new PoolClosedError(this.connectionName, this.side));
                return;
            }

            waiter.resolveAcquire(this.handOutConnection(newConnection));
        }
        catch (creationFailure)
        {
            waiter.rejectAcquire(creationFailure);
        }
    }

    private startReaperIfNotRunning(): void
    {
        if (this.reaperTimer !== null || this.hasBeenDrained)
        {
            return;
        }

        this.reaperTimer = setInterval(() =>
        {
            // One `sweep()` is a full maintenance tick: retire dead,
            // lifetime-expired, and idle-timed-out connections, then
            // backfill the pool back up to `min`.
            //
            // `setInterval` discards whatever its callback returns, so
            // there is no caller here that could await the promise.
            // `void` states that the float is deliberate rather than a
            // forgotten `await`. It is safe because `sweep()` is total
            // — every failure inside is routed to
            // `reportMaintenanceFailure`, so it never rejects and needs
            // no `.catch()` to keep the runtime quiet.
            void this.sweep();
        }, this.reaperIntervalMs);

        this.reaperTimer.unref();
    }

    private stopReaper(): void
    {
        if (this.reaperTimer !== null)
        {
            clearInterval(this.reaperTimer);
            this.reaperTimer = null;
        }
    }

    private async sweep(): Promise<void>
    {
        if (this.isSweepInFlight || this.hasBeenDrained)
        {
            return;
        }

        this.isSweepInFlight = true;

        try
        {
            await this.retireExpiredIdleConnections();
            await this.backfillToMinimum();
        }
        finally
        {
            this.isSweepInFlight = false;
        }
    }

    /**
     * Dead and lifetime-expired idles retire unconditionally (the
     * backfill restores `min`); plain idle-timeout retirement stops
     * at `min`, oldest first — so a warm floor of `min` connections
     * never churns. In-use connections are never touched.
     */
    private async retireExpiredIdleConnections(): Promise<void>
    {
        const nowMonotonicMs = this.monotonicNowMs();

        // Expired means unusable, not merely cold: the driver reported
        // the socket dead, or the connection has outlived
        // `maxLifetimeSeconds` since it was opened. Either way it can
        // never be handed out again, so it retires regardless of `min`.
        const expiredConnections = this.idleConnections.filter((idleConnection) =>
            idleConnection.state === PooledConnectionState.Dead
            || idleConnection.ageSeconds(nowMonotonicMs) > this.poolConfig.maxLifetimeSeconds);

        for (const expiredConnection of expiredConnections)
        {
            this.removeFromIdle(expiredConnection);
            await this.destroyEvictedConnection(expiredConnection);
        }

        let removableCount = this.currentSize() - this.poolConfig.min;

        if (removableCount <= 0)
        {
            return;
        }

        // Timed out means merely cold, not unusable: the connection is
        // still healthy, it has just gone unused for longer than
        // `idleTimeoutSeconds`. Retiring it sheds surplus capacity the
        // workload no longer needs, which is why `removableCount` caps
        // the loop — this retirement must never eat into `min`.
        const idleTimedOutConnections = this.idleConnections.filter((idleConnection) =>
            idleConnection.idleSeconds(nowMonotonicMs) > this.poolConfig.idleTimeoutSeconds);

        for (const timedOutConnection of idleTimedOutConnections)
        {
            if (removableCount <= 0)
            {
                return;
            }

            this.removeFromIdle(timedOutConnection);
            await this.destroyEvictedConnection(timedOutConnection);
            removableCount -= 1;
        }
    }

    /**
     * Restores `min` once the pool has served its first use — never
     * before, so a configured-but-unused pool stays at zero sockets.
     * A creation failure stops this sweep's backfill and is reported;
     * the next sweep retries.
     */
    private async backfillToMinimum(): Promise<void>
    {
        if (this.hasServedFirstUse === false)
        {
            return;
        }

        while (this.currentSize() + this.creatingCount < this.poolConfig.min)
        {
            if (this.hasBeenDrained)
            {
                return;
            }

            try
            {
                const newConnection = await this.createPhysicalConnection();

                if (this.hasBeenDrained)
                {
                    await this.closeConnection(newConnection);
                    return;
                }

                this.idleConnections.push(newConnection);
            }
            catch (creationFailure)
            {
                this.reportMaintenanceFailure(creationFailure);
                return;
            }
        }
    }

    private async destroyEvictedConnection(connection: PooledConnection): Promise<void>
    {
        this.evictedTotal += 1;
        await this.closeConnection(connection);
    }

    /**
     * Teardown of one connection. Close failures are reported, never
     * thrown — teardown paths (eviction, drain, post-drain returns)
     * must always run to completion.
     */
    private async closeConnection(connection: PooledConnection): Promise<void>
    {
        if (connection.state !== PooledConnectionState.Dead)
        {
            connection.markRetiring();
        }

        try
        {
            await connection.driverConnection.close();
        }
        catch (closeFailure)
        {
            this.reportMaintenanceFailure(closeFailure);
        }

        connection.markClosed();
    }

    /**
     * The drain's grace window: holds the caller until every in-use
     * connection has come home, or `graceMs` expires — whichever
     * happens first. With nothing checked out, or no grace budget,
     * there is nothing to wait for and the caller resumes at once.
     *
     * A promise is the only way to express that wait, because what is
     * being waited on happens on somebody else's call stack: each
     * connection comes home through a `release()` call made later by
     * whichever caller finishes its work. There is no value here to
     * await.
     *
     * So nothing in the executor returns the outcome, and nothing
     * needs to — settling is a CALL, not a return. The body arms two
     * wake-ups and hands `resolveWait`, the promise's own settle
     * handle, to both: the grace timer, which fires when the window
     * expires, and `notifyAllInUseReleased`, the field `release()`
     * invokes (via `settleDrainWaitIfAllReleased`) once the last
     * connection is back. Either one calling `resolveWait()` is what
     * resolves this promise and resumes `drain()`'s await.
     *
     * Whichever path wins disarms the other — the timer nulls the
     * field, the field's handler clears the timer — so the wait
     * settles exactly once and the pool never keeps a live callback
     * into a drain that has already moved on.
     */
    private waitForInUseConnections(graceMs: number): Promise<void>
    {
        if (this.inUseConnections.size === 0 || graceMs <= 0)
        {
            return Promise.resolve();
        }

        return new Promise<void>((resolveWait) =>
        {
            const graceTimer = setTimeout(() =>
            {
                this.notifyAllInUseReleased = null;
                resolveWait();
            }, graceMs);

            this.notifyAllInUseReleased = (): void =>
            {
                clearTimeout(graceTimer);
                this.notifyAllInUseReleased = null;
                resolveWait();
            };
        });
    }

    private settleDrainWaitIfAllReleased(): void
    {
        if (this.inUseConnections.size === 0 && this.notifyAllInUseReleased !== null)
        {
            this.notifyAllInUseReleased();
        }
    }

    private removeFromIdle(connectionToRemove: PooledConnection): void
    {
        // A position in the idle array, not a stable id or a key of any
        // kind: `indexOf` matches on object identity, so it finds this
        // exact `PooledConnection` instance and the position shifts
        // whenever a neighbour is popped or spliced — never cache it.
        // `-1` means the connection has already left the idle set (an
        // acquire popped it first), which makes removal a no-op.
        const connectionIndex = this.idleConnections.indexOf(connectionToRemove);

        if (connectionIndex !== -1)
        {
            this.idleConnections.splice(connectionIndex, 1);
        }
    }

    private buildAcquireTimeoutError(): ConnectionAcquireTimeoutError
    {
        return new ConnectionAcquireTimeoutError(
            this.connectionName,
            this.side,
            this.poolConfig.acquireTimeoutMs,
            this.stats(),
            this.poolConfig.max
        );
    }

    private currentSize(): number
    {
        return this.idleConnections.length + this.inUseConnections.size;
    }
}
