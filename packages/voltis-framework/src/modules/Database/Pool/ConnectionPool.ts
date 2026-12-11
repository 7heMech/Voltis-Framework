import { AcquireQueue } from "#voltis/modules/Database/Pool/AcquireQueue";
import { ConnectionAcquireTimeoutError } from "#voltis/modules/Database/Errors/ConnectionAcquireTimeoutError";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { PoolClosedError } from "#voltis/modules/Database/Errors/PoolClosedError";
import { PooledConnection } from "#voltis/modules/Database/Pool/PooledConnection";
import { PooledConnectionState } from "#voltis/modules/Database/Types/PooledConnectionState";
import { SessionResetMode } from "#voltis/modules/Database/Types/SessionResetMode";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { ConnectionFactory } from "#voltis/modules/Database/Types/ConnectionFactory";
import type { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type { PoolDrainResult } from "#voltis/modules/Database/Types/PoolDrainResult";
import type { PoolStats } from "#voltis/modules/Database/Types/PoolStats";
import type { ResolvedPoolConfig } from "#voltis/modules/Database/Types/ResolvedPoolConfig";
import type { ServedAcquireWaiter } from "#voltis/modules/Database/Pool/AcquireQueue";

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
 * OWNERSHIP is total: every connection the pool owns is in exactly one
 * of three containers at all times — `idleConnections`,
 * `inUseConnections`, or `checkingOutConnections` (the window in which
 * a boundary check is running on a connection that is neither idle nor
 * in use: an acquire's checks on a claimed idle candidate, or a
 * release's session reset). `size` counts all three, so no concurrent
 * path can under-read the pool across an `await`. The CREATING stage lives on
 * the pool as a counter — a `PooledConnection` wrapper exists only
 * once a physical connection does — and claims capacity against `max`
 * without counting into `size`. Leaving a container is a CLAIM:
 * whichever path removes a connection from its container owns its
 * teardown or hand-off, so two paths racing over the same connection
 * can never both act on it.
 *
 * `acquireTimeoutMs` is the real ceiling on one acquire: ONE deadline
 * is minted at `acquire()` entry and every stage spends from it. The
 * idle walk's validation pings race the remaining window (a ping that
 * loses the race is a failed validation — the probe is still wedged on
 * the socket, so the candidate is destroyed), queue waits are bounded
 * by the remainder, and any connection establishment performed on a
 * caller's behalf races what is left. Work that outlives its caller
 * settles in the background: a late creation serves the next waiter,
 * parks idle, or (after a drain) is closed; an abandoned ping's
 * eventual outcome is absorbed, never floated unhandled.
 *
 * Failures with no waiting caller — reaper backfill creations, close
 * failures during retirement, creations that outlived their caller —
 * are never swallowed: they go to the required
 * `reportMaintenanceFailure` callback, which the owning layer wires
 * into its logging.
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
    private readonly checkingOutConnections = new Set<PooledConnection>();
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
    private notifyAllOutstandingSettled: (() => void) | null = null;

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
     * fresh connection under `max`, else a FIFO wait — all bounded
     * together by ONE deadline minted at entry: pings, creation, and
     * the wait spend from the same `acquireTimeoutMs` window, never
     * each from a fresh one.
     */
    public async acquire(): Promise<PooledConnection>
    {
        if (this.hasBeenDrained)
        {
            throw new PoolClosedError(this.connectionName, this.side);
        }

        this.hasServedFirstUse = true;
        this.startReaperIfNotRunning();

        const deadlineAtMonotonicMs = this.monotonicNowMs() + this.poolConfig.acquireTimeoutMs;

        const reusableConnection = await this.takeHealthyIdleConnection(deadlineAtMonotonicMs);

        if (reusableConnection !== null)
        {
            return this.handOutConnection(reusableConnection);
        }

        // The idle walk above may have awaited (candidate teardowns),
        // so a drain can have landed since the entry check. Re-check
        // before opening a socket or parking in a queue the drain has
        // already swept — a post-drain caller fails loud NOW, never as
        // a timeout `acquireTimeoutMs` later.
        if (this.hasBeenDrained)
        {
            throw new PoolClosedError(this.connectionName, this.side);
        }

        if (this.currentSize() + this.creatingCount < this.poolConfig.max)
        {
            return await this.createConnectionForCaller(deadlineAtMonotonicMs);
        }

        // At `max` with nothing reusable to hand out: the caller parks
        // here on a promise this method never settles itself. The
        // resolve/reject handles go into the FIFO queue, so whoever
        // frees capacity next settles them — `release()` hands over a
        // healthy returning connection, or the post-eviction
        // replacement creation resolves/rejects the waiter it is
        // attributed to. If neither arrives before the acquire's
        // deadline, the queue's own timer rejects with
        // `ConnectionAcquireTimeoutError` instead of waiting forever.
        // The wait is bounded by the window's REMAINDER — the idle
        // walk above already spent from it — and a spent window fails
        // now, exactly as the timer would.
        const remainingWaitMs = deadlineAtMonotonicMs - this.monotonicNowMs();

        if (remainingWaitMs <= 0)
        {
            throw this.buildAcquireTimeoutError();
        }

        return await new Promise<PooledConnection>((resolveAcquire, rejectAcquire) =>
        {
            this.acquireQueue.enqueue(
                { resolveAcquire, rejectAcquire },
                {
                    timeoutMs: remainingWaitMs,
                    deadlineAtMonotonicMs,
                },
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
    /**
     * The release-hygiene decision, by the configured mode: `"off"`
     * never resets, `"always"` resets every release, `"auto"` (the
     * default) resets only connections an execution path marked dirty
     * — so clean traffic pays no extra round trip, ever.
     */
    private requiresSessionResetAtRelease(connectionToRelease: PooledConnection): boolean
    {
        if (this.poolConfig.resetSessionOnRelease === SessionResetMode.Off)
        {
            return false;
        }

        if (this.poolConfig.resetSessionOnRelease === SessionResetMode.Always)
        {
            return true;
        }

        return connectionToRelease.isSessionDirty;
    }

    /**
     * Run the driver's session reset on a connection being released.
     * The caller owns the connection in `checkingOutConnections` for
     * the whole round trip, so it stays counted and drain-sweepable.
     * Success clears the dirty record; failure marks the connection
     * dead and reports — the caller evicts it, because a session whose
     * reset failed must never re-enter circulation carrying state.
     */
    private async resetSessionForRelease(connectionToRelease: PooledConnection): Promise<boolean>
    {
        try
        {
            await connectionToRelease.driverConnection.resetSession();
            connectionToRelease.clearSessionDirty();

            return true;
        }
        catch (resetFailure)
        {
            const failureDetail = ThrownValueDescriber.messageOf(resetFailure);

            connectionToRelease.markDead(
                resetFailure instanceof DatabaseError
                    ? resetFailure
                    : new ConnectionLostError(
                        `the '${this.connectionName}' (${this.side}) pool`,
                        `resetting its session state at release failed: ${failureDetail}`,
                        { cause: resetFailure }
                    )
            );
            this.reportMaintenanceFailure(new Error(
                `Resetting the session state on a released '${this.connectionName}' (${this.side}) connection ` +
                `failed — the connection is evicted rather than returned carrying a previous borrower's ` +
                `session state (temp tables, session SETs). Reset failure: ${failureDetail}`,
                { cause: resetFailure }
            ));

            return false;
        }
    }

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
            this.settleDrainWaitIfAllSettled();
            return;
        }

        // Safety net for the never-hand-back invariant: a connection
        // that is already closed, or whose close is in flight, must not
        // re-enter circulation — `markIdle`/hand-out on a torn-down
        // socket poisons the idle set with a connection every later
        // acquire fails on. No pool path produces this state (only
        // pool policy closes connections, and never in-use ones), so
        // reaching here means an upstream invariant broke — report it
        // rather than silently absorbing it, and let the freed
        // capacity serve the next waiter.
        if (connectionToRelease.state === PooledConnectionState.Closed
            || connectionToRelease.state === PooledConnectionState.Retiring)
        {
            this.reportMaintenanceFailure(new Error(
                `A connection released to the '${this.connectionName}' (${this.side}) pool was already ` +
                `${connectionToRelease.state} — dropped instead of re-entering the pool.`
            ));
            this.startReplacementForNextWaiter();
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

        // Session hygiene BEFORE the connection re-enters circulation —
        // waiter hand-off and idle parking alike receive a session as
        // freshly established, never one carrying a previous borrower's
        // temp tables or session SETs.
        if (this.requiresSessionResetAtRelease(connectionToRelease))
        {
            // Owned and counted for the whole round trip: a release-time
            // reset is a boundary check like a checkout's validation
            // ping, so the connection sits in `checkingOutConnections`
            // while it runs — `currentSize()` keeps counting it (an
            // acquire at `max` queues instead of opening a breach
            // socket) and a drain waits on it, or force-closes it at
            // grace expiry.
            this.checkingOutConnections.add(connectionToRelease);

            const resetSucceeded = await this.resetSessionForRelease(connectionToRelease);

            // The claim rule on resume: the delete IS the claim. A
            // failed delete means a drain's grace expired mid-reset and
            // its force-close already owned (and closed) this
            // connection — nothing further belongs to this path.
            if (this.checkingOutConnections.delete(connectionToRelease) === false)
            {
                return;
            }

            // The reset awaited: a drain may have begun meanwhile and
            // be waiting on this connection — close it out and settle
            // the drain's wait, mirroring the drained-entry branch
            // above.
            if (this.hasBeenDrained)
            {
                await this.closeConnection(connectionToRelease);
                this.settleDrainWaitIfAllSettled();
                return;
            }

            if (resetSucceeded === false)
            {
                await this.destroyEvictedConnection(connectionToRelease);
                this.startReplacementForNextWaiter();
                return;
            }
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
     * waiter is rejected, idle connections close now, and outstanding
     * connections — in use, mid-checkout on a validation ping, or
     * mid-release on a session reset — get `inUseGraceMs` to come
     * home (each closing as it settles) before the survivors are
     * force-closed. Idempotent — a second drain reports zeros.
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

        // The splice is the claim on every idle connection at once, so
        // their closes run CONCURRENTLY: each close is bounded at the
        // adapter, and a serial pass would pay that bound once per
        // half-open socket — N sockets, N deadlines — before the grace
        // window even opened. `closeConnection` never rejects (a
        // failure is reported, not thrown), so nothing here can fail
        // part-way.
        await Promise.all(this.idleConnections.splice(0).map((idleConnection) => this.closeConnection(idleConnection)));

        await this.waitForOutstandingConnections(inUseGraceMs);

        let forceClosedCount = 0;

        for (const survivingConnection of [...this.inUseConnections, ...this.checkingOutConnections])
        {
            // The claim rule: this snapshot was taken before the loop's
            // first await, so a release or a checkout path settling
            // while an earlier force-close was in flight may have torn
            // its connection down already. Only the path that removes a
            // connection from its container closes it — a failed
            // removal means someone else owned the teardown.
            const isStillOwnedHere =
                this.inUseConnections.delete(survivingConnection)
                || this.checkingOutConnections.delete(survivingConnection);

            if (isStillOwnedHere === false)
            {
                continue;
            }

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
            checkingOut: this.checkingOutConnections.size,
            creating: this.creatingCount,
            waiting: this.acquireQueue.waitingCount,
            acquiredTotal: this.acquiredTotal,
            createdTotal: this.createdTotal,
            evictedTotal: this.evictedTotal,
        };
    }

    /**
     * Walks the idle set from the hand-out end (most recently
     * released first — warm reuse; the cold tail is what idle
     * retirement shrinks). Every candidate popped moves into the
     * checking-out container — still owned and counted while its
     * boundary checks run, so a concurrent acquire can neither
     * under-read `size` past `max` nor take the same candidate. Dead
     * and lifetime-expired candidates are destroyed and the walk
     * continues; a long-idle one must survive a validation ping —
     * raced against the acquire's remaining window — to be handed
     * out.
     *
     * When the window is already spent at a candidate that needs a
     * ping, the walk stops: the LIFO order means every deeper
     * candidate has idled even longer and needs a ping too, so there
     * is nothing left the spent window could hand out. The unprobed
     * candidate is innocent — it returns to the idle set — and the
     * acquire fails exactly as the queue timer would.
     *
     * A drain landing while a candidate is out on its ping is
     * honoured on resume: whoever still owns the candidate — this
     * walk, or the drain's force-close after grace expiry — tears it
     * down exactly once, and the caller fails with `PoolClosedError`.
     */
    private async takeHealthyIdleConnection(deadlineAtMonotonicMs: number): Promise<PooledConnection | null>
    {
        let candidate = this.idleConnections.pop();

        while (candidate !== undefined)
        {
            this.checkingOutConnections.add(candidate);

            const nowMonotonicMs = this.monotonicNowMs();

            const isExpired =
                candidate.state === PooledConnectionState.Dead
                || candidate.ageSeconds(nowMonotonicMs) > this.poolConfig.maxLifetimeSeconds;

            if (isExpired)
            {
                // Decided synchronously — the candidate leaves the
                // checking-out container before the teardown awaits, so
                // this walk owns the destroy outright.
                this.checkingOutConnections.delete(candidate);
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
                const remainingBudgetMs = deadlineAtMonotonicMs - nowMonotonicMs;

                if (remainingBudgetMs <= 0)
                {
                    this.checkingOutConnections.delete(candidate);
                    this.idleConnections.push(candidate);
                    throw this.buildAcquireTimeoutError();
                }

                const hasSurvivedPing = await this.validateWithPingWithinBudget(candidate, remainingBudgetMs);

                if (this.hasBeenDrained)
                {
                    await this.closeCandidateIfStillOwned(candidate);
                    throw new PoolClosedError(this.connectionName, this.side);
                }

                if (hasSurvivedPing === false)
                {
                    this.checkingOutConnections.delete(candidate);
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
     * The ownership handshake for a checkout interrupted by a drain:
     * the delete IS the claim. When the drain's grace expired first,
     * its force-close already removed (and closed) the candidate, the
     * delete here misses, and this path closes nothing — the two
     * paths can never both tear down the same connection.
     */
    private async closeCandidateIfStillOwned(candidate: PooledConnection): Promise<void>
    {
        if (this.checkingOutConnections.delete(candidate) === false)
        {
            return;
        }

        await this.closeConnection(candidate);
        this.settleDrainWaitIfAllSettled();
    }

    /**
     * The half-open-socket probe, raced against the acquire's
     * remaining window. The trigger condition (peer reset, NAT or
     * firewall idle eviction, laptop sleep) is exactly the one where
     * the probe's write blocks on TCP retransmission until the OS
     * gives up — minutes — so an unbounded await here would wedge the
     * acquire far past `acquireTimeoutMs` while the candidate sits in
     * `checkingOutConnections`, permanently consuming a slot against
     * `max`. A ping that loses the race is a failed validation like
     * any other: `false` back to the walk, which destroys the
     * candidate — the probe is still wedged on its socket, so the
     * connection cannot be handed out or returned to idle.
     *
     * A failed ping is expected pool maintenance, but every failure —
     * fast rejection or lost race — is still reported: a pattern of
     * ping deaths is actionable operations signal.
     */
    private async validateWithPingWithinBudget(candidate: PooledConnection, budgetMs: number): Promise<boolean>
    {
        const pingPromise = candidate.driverConnection.ping();
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

        try
        {
            await Promise.race([
                pingPromise,
                new Promise<never>((_neverResolves, rejectAtDeadline) =>
                {
                    deadlineTimer = setTimeout(() =>
                    {
                        this.absorbPingSettlingLate(pingPromise);
                        rejectAtDeadline(new Error(
                            `The validation ping on a long-idle connection from the ` +
                            `'${this.connectionName}' (${this.side}) pool did not settle within the ` +
                            `acquire's remaining ${Math.ceil(budgetMs)}ms window — the socket is ` +
                            `presumed half-open and the candidate is destroyed.`
                        ));
                    }, budgetMs);
                }),
            ]);

            return true;
        }
        catch (pingFailure)
        {
            this.reportMaintenanceFailure(pingFailure);

            return false;
        }
        finally
        {
            clearTimeout(deadlineTimer);
        }
    }

    /**
     * Adopts a ping whose race was lost. Its eventual rejection is
     * reported — it names WHY the socket wedged (a reset, the OS
     * retransmission timeout), which the deadline that abandoned it
     * could not know. A late success needs no action: the candidate
     * was already destroyed as unvalidatable, and success is the one
     * settlement the runtime never reports as unhandled.
     */
    private absorbPingSettlingLate(pingPromise: Promise<void>): void
    {
        void pingPromise.catch((lateFailure: unknown) =>
        {
            this.reportMaintenanceFailure(lateFailure);
        });
    }

    private handOutConnection(connection: PooledConnection): PooledConnection
    {
        this.checkingOutConnections.delete(connection);
        connection.markInUse();
        this.inUseConnections.add(connection);
        this.acquiredTotal += 1;

        return connection;
    }

    private async createConnectionForCaller(deadlineAtMonotonicMs: number): Promise<PooledConnection>
    {
        // The idle walk already spent from the acquire's window, so
        // the creation races the REMAINDER — never a fresh window.
        const remainingBudgetMs = deadlineAtMonotonicMs - this.monotonicNowMs();
        const newConnection = await this.createConnectionWithinBudget(remainingBudgetMs);

        if (this.hasBeenDrained)
        {
            await this.closeConnection(newConnection);
            throw new PoolClosedError(this.connectionName, this.side);
        }

        return this.handOutConnection(newConnection);
    }

    /**
     * Creation bounded by the caller's remaining acquire window, so
     * `acquireTimeoutMs` holds even when the driver's connect stalls
     * (an unreachable host waiting out the OS TCP timeout). At the
     * deadline the caller rejects with `ConnectionAcquireTimeoutError`
     * — and the in-flight creation is handed to the background, where
     * its eventual outcome is absorbed rather than wasted or leaked.
     *
     * Creation failures inside the window propagate to the caller as
     * the driver's translated `ConnectionFailedError` — the acquire
     * that needed the connection is the failure's owner.
     */
    private async createConnectionWithinBudget(budgetMs: number): Promise<PooledConnection>
    {
        // A spent window (a waiter served at the very edge of its
        // deadline) fails exactly as the queue timer would have —
        // never a free fresh window.
        if (budgetMs <= 0)
        {
            throw this.buildAcquireTimeoutError();
        }

        const creationPromise = this.createPhysicalConnection();
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

        try
        {
            return await Promise.race([
                creationPromise,
                new Promise<never>((_neverResolves, rejectAtDeadline) =>
                {
                    deadlineTimer = setTimeout(() =>
                    {
                        this.absorbCreationSettlingLate(creationPromise);
                        rejectAtDeadline(this.buildAcquireTimeoutError());
                    }, budgetMs);
                }),
            ]);
        }
        finally
        {
            clearTimeout(deadlineTimer);
        }
    }

    /**
     * Adopts a creation whose caller already timed out. The float is
     * deliberate and safe: both settle paths are handled — a late
     * connection is placed (waiter, idle, or closed after a drain) and
     * a late failure is reported as maintenance, so nothing rejects
     * unhandled and no socket leaks.
     */
    private absorbCreationSettlingLate(creationPromise: Promise<PooledConnection>): void
    {
        void creationPromise.then(
            (lateConnection) => this.placeLateConnection(lateConnection),
            (lateFailure: unknown) =>
            {
                this.reportMaintenanceFailure(lateFailure);
            }
        );
    }

    /**
     * A connection that arrived after its caller gave up is still a
     * paid-for socket: it serves the next waiter, else parks idle for
     * the next acquire — and after a drain it is closed, never
     * leaked.
     */
    private async placeLateConnection(lateConnection: PooledConnection): Promise<void>
    {
        if (this.hasBeenDrained)
        {
            await this.closeConnection(lateConnection);
            return;
        }

        const nextWaiter = this.acquireQueue.takeNextWaiter();

        if (nextWaiter !== null)
        {
            nextWaiter.resolveAcquire(this.handOutConnection(lateConnection));
            return;
        }

        lateConnection.markIdle(this.monotonicNowMs());
        this.idleConnections.push(lateConnection);
    }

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
     * owner. Taking the waiter disarms its queue timeout, but its
     * deadline travels with it: the replacement creation races the
     * REMAINDER of the waiter's original window, never a fresh one.
     * The floated promise is safe: every path inside settles the
     * waiter and the method never rejects.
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

    private async createReplacementForWaiter(waiter: ServedAcquireWaiter): Promise<void>
    {
        try
        {
            const remainingBudgetMs = waiter.deadlineAtMonotonicMs - this.monotonicNowMs();
            const newConnection = await this.createConnectionWithinBudget(remainingBudgetMs);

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
     *
     * Both walks run over SNAPSHOTS of suspects, and every awaited
     * destroy is a window in which an acquire can pop — or a drain
     * can sweep — any connection still listed. So each iteration
     * re-checks the drain flag, and removal from the idle set is the
     * CLAIM: a connection someone else already took is theirs to deal
     * with, never destroyed from here.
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
            if (this.hasBeenDrained)
            {
                return;
            }

            // The removal IS the claim — a miss means an acquire or a drain took it first, and owns its teardown.
            if (this.removeFromIdle(expiredConnection) === false)
            {
                continue;
            }

            await this.destroyEvictedConnection(expiredConnection);
        }

        if (this.currentSize() - this.poolConfig.min <= 0)
        {
            return;
        }

        // Timed out means merely cold, not unusable: the connection is
        // still healthy, it has just gone unused for longer than
        // `idleTimeoutSeconds`. Retiring it sheds surplus capacity the
        // workload no longer needs. The floor check runs LIVE per
        // iteration — concurrent evictions during an awaited destroy
        // also shrink the pool, and this retirement must never eat
        // into `min`.
        const idleTimedOutConnections = this.idleConnections.filter((idleConnection) =>
            idleConnection.idleSeconds(nowMonotonicMs) > this.poolConfig.idleTimeoutSeconds);

        for (const timedOutConnection of idleTimedOutConnections)
        {
            if (this.hasBeenDrained)
            {
                return;
            }

            if (this.currentSize() - this.poolConfig.min <= 0)
            {
                return;
            }

            if (this.removeFromIdle(timedOutConnection) === false)
            {
                continue;
            }

            await this.destroyEvictedConnection(timedOutConnection);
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
     * The drain's grace window: holds the caller until every
     * outstanding connection — in use, mid-checkout on its validation
     * ping, or mid-release on its session reset — has settled, or
     * `graceMs` expires, whichever happens first. This is ONE shared window for all outstanding
     * connections collectively, never a per-connection allowance.
     * With nothing outstanding, or no grace budget, there is nothing
     * to wait for and the caller resumes at once.
     *
     * A promise is the only way to express that wait, because what is
     * being waited on happens on somebody else's call stack: each
     * connection settles through a later `release()` call — or a
     * checkout path discovering the drain — made by whichever caller
     * finishes its work. There is no value here to await.
     *
     * So nothing in the executor returns the outcome, and nothing
     * needs to — settling is a CALL, not a return. The body arms two
     * wake-ups and hands `resolveWait`, the promise's own settle
     * handle, to both: the grace timer, which fires when the window
     * expires, and `notifyAllOutstandingSettled`, the field the
     * settling paths invoke (via `settleDrainWaitIfAllSettled`) once
     * the last outstanding connection is accounted for. Either one
     * calling `resolveWait()` is what resolves this promise and
     * resumes `drain()`'s await.
     *
     * Whichever path wins disarms the other — the timer nulls the
     * field, the field's handler clears the timer — so the wait
     * settles exactly once and the pool never keeps a live callback
     * into a drain that has already moved on.
     */
    private waitForOutstandingConnections(graceMs: number): Promise<void>
    {
        if (this.outstandingConnectionCount() === 0 || graceMs <= 0)
        {
            return Promise.resolve();
        }

        return new Promise<void>((resolveWait) =>
        {
            const graceTimer = setTimeout(() =>
            {
                this.notifyAllOutstandingSettled = null;
                resolveWait();
            }, graceMs);

            this.notifyAllOutstandingSettled = (): void =>
            {
                clearTimeout(graceTimer);
                this.notifyAllOutstandingSettled = null;
                resolveWait();
            };
        });
    }

    private settleDrainWaitIfAllSettled(): void
    {
        if (this.outstandingConnectionCount() === 0 && this.notifyAllOutstandingSettled !== null)
        {
            this.notifyAllOutstandingSettled();
        }
    }

    /** Connections a drain must wait on: checked out to callers, or mid-boundary-check (validation ping, session reset). */
    private outstandingConnectionCount(): number
    {
        return this.inUseConnections.size + this.checkingOutConnections.size;
    }

    /**
     * Removal is the ownership claim. A position in the idle array,
     * not a stable id or a key of any kind: `indexOf` matches on
     * object identity, so it finds this exact `PooledConnection`
     * instance and the position shifts whenever a neighbour is popped
     * or spliced — never cache it. A `false` return means the
     * connection already left the idle set (an acquire popped it, or
     * a drain spliced it) — someone else owns it now, and the caller
     * must leave it alone.
     */
    private removeFromIdle(connectionToRemove: PooledConnection): boolean
    {
        const connectionIndex = this.idleConnections.indexOf(connectionToRemove);

        if (connectionIndex === -1)
        {
            return false;
        }

        this.idleConnections.splice(connectionIndex, 1);

        return true;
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
        return this.idleConnections.length + this.inUseConnections.size + this.checkingOutConnections.size;
    }
}
