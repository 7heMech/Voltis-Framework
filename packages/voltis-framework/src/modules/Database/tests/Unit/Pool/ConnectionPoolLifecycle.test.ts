import { describe, expect, test } from "bun:test";

import { ConnectionAcquireTimeoutError } from "@voltis/modules/Database/Errors/ConnectionAcquireTimeoutError";
import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { PoolClosedError } from "@voltis/modules/Database/Errors/PoolClosedError";
import { PooledConnection } from "@voltis/modules/Database/Pool/PooledConnection";
import { ProgrammedConnectionFactory } from "@voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import type { ConnectionFactory } from "@voltis/modules/Database/Types/ConnectionFactory";
import type { ConnectionPoolOptions } from "@voltis/modules/Database/Pool/ConnectionPool";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { ResolvedPoolConfig } from "@voltis/modules/Database/Types/ResolvedPoolConfig";

const BASE_POOL_CONFIG: ResolvedPoolConfig = {
    min: 0,
    max: 10,
    acquireTimeoutMs: 10_000,
    idleTimeoutSeconds: 60,
    maxLifetimeSeconds: 1_800,
    validatePingAfterIdleSeconds: 60,
    resetSessionOnRelease: "off",
};

function buildPool(
    overrides: Partial<ResolvedPoolConfig>,
    factory: ConnectionFactory,
    options?: ConnectionPoolOptions
): { pool: ConnectionPool; maintenanceFailures: unknown[] }
{
    const maintenanceFailures: unknown[] = [];
    const pool = new ConnectionPool(
        "primary",
        ConnectionSide.Write,
        { ...BASE_POOL_CONFIG, ...overrides },
        factory,
        (failure: unknown): void =>
        {
            maintenanceFailures.push(failure);
        },
        options
    );

    return { pool, maintenanceFailures };
}

/** Observes one acquire promise without awaiting it. */
function observeAcquire(acquirePromise: Promise<PooledConnection>): {
    outcome: () => "pending" | "resolved" | "rejected";
    connection: () => PooledConnection | null;
    rejection: () => unknown;
}
{
    let settledOutcome: "pending" | "resolved" | "rejected" = "pending";
    let resolvedConnection: PooledConnection | null = null;
    let rejectionReason: unknown = null;

    acquirePromise.then(
        (connection) =>
        {
            settledOutcome = "resolved";
            resolvedConnection = connection;
        },
        (reason: unknown) =>
        {
            settledOutcome = "rejected";
            rejectionReason = reason;
        }
    );

    return {
        outcome: (): "pending" | "resolved" | "rejected" => settledOutcome,
        connection: (): PooledConnection | null => resolvedConnection,
        rejection: (): unknown => rejectionReason,
    };
}

/**
 * A driver connection whose close() parks until the test opens the
 * gate — the deterministic lever for choreographing what happens
 * WHILE an eviction's teardown is still in flight.
 */
function gatedCloseConnection(): {
    connection: DriverConnection;
    underlying: FakeDriverConnection;
    openCloseGate: () => void;
}
{
    const underlying = new FakeDriverConnection();
    let settleGate: () => void = (): void => {};
    const closeGate = new Promise<void>((resolveGate) =>
    {
        settleGate = resolveGate;
    });

    const connection: DriverConnection = {
        execute: (statement) => underlying.execute(statement),
        executeRaw: (sqlText) => underlying.executeRaw(sqlText),
        openCursor: (statement, batchSize) => underlying.openCursor(statement, batchSize),
        ping: () => underlying.ping(),
        onDeath: (notifyDeath): void =>
        {
            underlying.onDeath(notifyDeath);
        },
        isEncrypted: () => underlying.isEncrypted(),
        resetSession: () => underlying.resetSession(),
        close: async (): Promise<void> =>
        {
            await closeGate;
            await underlying.close();
        },
    };

    return {
        connection,
        underlying,
        openCloseGate: (): void =>
        {
            settleGate();
        },
    };
}

async function captureRejection(consume: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await consume();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to reject, but it resolved");
}

/**
 * A driver connection whose ping() parks until the test opens the
 * gate — the deterministic lever for choreographing what happens
 * WHILE a checkout's validation ping is still in flight.
 */
function gatedPingConnection(): {
    connection: DriverConnection;
    underlying: FakeDriverConnection;
    openPingGate: () => void;
}
{
    const underlying = new FakeDriverConnection();
    let settleGate: () => void = (): void => {};
    const pingGate = new Promise<void>((resolveGate) =>
    {
        settleGate = resolveGate;
    });

    const connection: DriverConnection = {
        execute: (statement) => underlying.execute(statement),
        executeRaw: (sqlText) => underlying.executeRaw(sqlText),
        openCursor: (statement, batchSize) => underlying.openCursor(statement, batchSize),
        ping: async (): Promise<void> =>
        {
            await pingGate;
            await underlying.ping();
        },
        onDeath: (notifyDeath): void =>
        {
            underlying.onDeath(notifyDeath);
        },
        isEncrypted: () => underlying.isEncrypted(),
        resetSession: () => underlying.resetSession(),
        close: () => underlying.close(),
    };

    return {
        connection,
        underlying,
        openPingGate: (): void =>
        {
            settleGate();
        },
    };
}

/**
 * A driver connection whose resetSession() parks until the test opens
 * the gate — the deterministic lever for choreographing what happens
 * WHILE a release's session reset is still in flight.
 */
function gatedResetConnection(): {
    connection: DriverConnection;
    underlying: FakeDriverConnection;
    openResetGate: () => void;
}
{
    const underlying = new FakeDriverConnection();
    let settleGate: () => void = (): void => {};
    const resetGate = new Promise<void>((resolveGate) =>
    {
        settleGate = resolveGate;
    });

    const connection: DriverConnection = {
        execute: (statement) => underlying.execute(statement),
        executeRaw: (sqlText) => underlying.executeRaw(sqlText),
        openCursor: (statement, batchSize) => underlying.openCursor(statement, batchSize),
        ping: () => underlying.ping(),
        onDeath: (notifyDeath): void =>
        {
            underlying.onDeath(notifyDeath);
        },
        isEncrypted: () => underlying.isEncrypted(),
        resetSession: async (): Promise<void> =>
        {
            await resetGate;
            await underlying.resetSession();
        },
        close: () => underlying.close(),
    };

    return {
        connection,
        underlying,
        openResetGate: (): void =>
        {
            settleGate();
        },
    };
}

describe("ConnectionPool — lifecycle", () => {
    describe("construction", () => {
        test("constructing a pool opens no sockets and starts no counters", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ min: 2 }, programmed.factory, { reaperIntervalMs: 5 });

            // Several would-be reaper intervals pass: with no first
            // use there is no reaper, no backfill, no creation.
            await Bun.sleep(25);

            expect(programmed.creationCount).toBe(0);
            expect(pool.stats()).toEqual({
                size: 0,
                idle: 0,
                inUse: 0,
                checkingOut: 0,
                creating: 0,
                waiting: 0,
                acquiredTotal: 0,
                createdTotal: 0,
                evictedTotal: 0,
            });
        });
    });

    describe("the max cap under concurrent demand", () => {
        test("ten parallel acquires with max 3 create exactly three connections; the rest queue and are served FIFO by releases", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();
            const { pool } = buildPool({ max: 3 }, programmed.factory);

            const acquirePromises = Array.from({ length: 10 }, () => pool.acquire());
            await Bun.sleep(0);

            expect(programmed.creationCount).toBe(3);
            // `size` counts OWNED connections — the three still being
            // created are pending, not owned.
            expect(pool.stats().size).toBe(0);
            expect(pool.stats().waiting).toBe(7);

            for (const pendingCreation of programmed.pendingCreations)
            {
                pendingCreation.settleWithNewConnection();
            }

            const firstThreeConnections = await Promise.all(acquirePromises.slice(0, 3));
            expect(pool.stats()).toMatchObject({ size: 3, inUse: 3, waiting: 7, createdTotal: 3 });

            // Each release hands the SAME connection to the next
            // waiter in arrival order — the queue drains with zero
            // further creations.
            let connectionToPassOn = firstThreeConnections[0];

            for (let waiterIndex = 3; waiterIndex < 10; waiterIndex += 1)
            {
                await pool.release(connectionToPassOn);
                connectionToPassOn = await acquirePromises[waiterIndex];
            }

            await pool.release(connectionToPassOn);
            await pool.release(firstThreeConnections[1]);
            await pool.release(firstThreeConnections[2]);

            const distinctConnections = new Set(await Promise.all(acquirePromises));
            expect(distinctConnections.size).toBe(3);
            expect(pool.stats()).toEqual({
                size: 3,
                idle: 3,
                inUse: 0,
                checkingOut: 0,
                creating: 0,
                waiting: 0,
                acquiredTotal: 10,
                createdTotal: 3,
                evictedTotal: 0,
            });
        });
    });

    describe("idle reuse", () => {
        test("the most recently released connection is handed out first — warm LIFO reuse", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 2 }, programmed.factory);

            const olderConnection = await pool.acquire();
            const newerConnection = await pool.acquire();
            await pool.release(olderConnection);
            await pool.release(newerConnection);

            const reacquired = await pool.acquire();

            expect(reacquired).toBe(newerConnection);
            expect(pool.stats().createdTotal).toBe(2);
            expect(reacquired.useCount).toBe(2);
        });
    });

    describe("waiter service", () => {
        test("a healthy return is handed to the queue head — same connection, no new creation", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            const heldConnection = await pool.acquire();
            const waiterObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            await pool.release(heldConnection);
            await Bun.sleep(0);

            expect(waiterObservation.outcome()).toBe("resolved");
            expect(waiterObservation.connection()).toBe(heldConnection);
            expect(pool.stats()).toMatchObject({ createdTotal: 1, acquiredTotal: 2, waiting: 0 });
        });

        test("waiters are served strictly in arrival order", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);
            const serviceOrder: string[] = [];

            const heldConnection = await pool.acquire();
            const secondCaller = pool.acquire().then(async (connection) =>
            {
                serviceOrder.push("second caller");
                await pool.release(connection);
            });
            const thirdCaller = pool.acquire().then(async (connection) =>
            {
                serviceOrder.push("third caller");
                await pool.release(connection);
            });
            await Bun.sleep(0);

            await pool.release(heldConnection);
            await Promise.all([secondCaller, thirdCaller]);

            expect(serviceOrder).toEqual(["second caller", "third caller"]);
        });
    });

    describe("release idempotence", () => {
        test("double release and releasing a connection the pool never handed out are both no-ops", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 2 }, programmed.factory);

            const heldConnection = await pool.acquire();
            await pool.release(heldConnection);
            await pool.release(heldConnection);

            const foreignConnection = new PooledConnection(new FakeDriverConnection(), 0);
            await pool.release(foreignConnection);

            expect(pool.stats()).toMatchObject({ size: 1, idle: 1, inUse: 0, acquiredTotal: 1 });
        });
    });

    describe("eviction at the release boundary — replacement attribution", () => {
        test("a dead return is destroyed and the next waiter gets a FRESH replacement", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            const heldConnection = await pool.acquire();
            const waiterObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            programmed.builtConnections[0].simulateDeath();
            await pool.release(heldConnection);
            await Bun.sleep(0);

            expect(waiterObservation.outcome()).toBe("resolved");
            expect(waiterObservation.connection()).not.toBe(heldConnection);
            expect(programmed.builtConnections[0].closeCount).toBe(1);
            expect(pool.stats()).toMatchObject({ evictedTotal: 1, createdTotal: 2 });
        });

        test("a lifetime-expired return is destroyed the same way — age is checked at the release boundary", async () => {
            let currentMonotonicMs = 0;
            const programmed = new ProgrammedConnectionFactory();
            // The acquire window must outlast the fake-clock jump below:
            // a waiter's deadline lives on the same monotonic clock, and
            // the replacement creation races only the REMAINDER of its
            // window — a jump past the deadline would (correctly) reject
            // the waiter as timed out instead of exercising replacement.
            const { pool } = buildPool({ max: 1, maxLifetimeSeconds: 300, acquireTimeoutMs: 400_000 }, programmed.factory, {
                monotonicNowMs: (): number => currentMonotonicMs,
            });

            const heldConnection = await pool.acquire();
            const waiterObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            currentMonotonicMs += 301_000;
            await pool.release(heldConnection);
            await Bun.sleep(0);

            expect(waiterObservation.outcome()).toBe("resolved");
            expect(waiterObservation.connection()).not.toBe(heldConnection);
            expect(pool.stats()).toMatchObject({ evictedTotal: 1, createdTotal: 2 });
        });

        test("when the replacement creation fails, THAT waiter is rejected with the creation failure — the outcome always has an owner", async () => {
            const replacementFailure = new Error("the replacement backend is unreachable");
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            const heldConnection = await pool.acquire();
            const waiterObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            programmed.builtConnections[0].simulateDeath();
            programmed.queueCreationFailure(replacementFailure);
            await pool.release(heldConnection);
            await Bun.sleep(0);

            expect(waiterObservation.outcome()).toBe("rejected");
            expect(waiterObservation.rejection()).toBe(replacementFailure);
        });

        test("a replacement is never started past max — capacity claimed while the eviction's teardown ran wins", async () => {
            // Choreography: the dead connection's close() is gated
            // open, so a NEW caller can claim the freed capacity
            // while the eviction is still tearing down. When the
            // teardown resumes, the pool is full again — the queued
            // waiter must NOT trigger an over-max creation.
            const gated = gatedCloseConnection();
            let creationCalls = 0;
            const factory: ConnectionFactory = async (): Promise<DriverConnection> =>
            {
                creationCalls += 1;

                return creationCalls === 1 ? gated.connection : new FakeDriverConnection();
            };
            const { pool } = buildPool({ max: 1 }, factory);

            const firstHolder = await pool.acquire();
            const queuedObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            gated.underlying.simulateDeath();
            const releaseInFlight = pool.release(firstHolder);
            await Bun.sleep(0);

            // The freed capacity goes to a brand-new caller while the
            // gated close still holds the eviction open.
            const lateArrival = await pool.acquire();
            expect(creationCalls).toBe(2);

            gated.openCloseGate();
            await releaseInFlight;

            // The queued waiter stays queued — no third creation.
            expect(creationCalls).toBe(2);
            expect(queuedObservation.outcome()).toBe("pending");
            expect(pool.stats()).toMatchObject({ size: 1, inUse: 1, waiting: 1, evictedTotal: 1 });

            // It is served the moment real capacity comes home.
            await pool.release(lateArrival);
            await Bun.sleep(0);
            expect(queuedObservation.outcome()).toBe("resolved");
            expect(queuedObservation.connection()).toBe(lateArrival);
        });
    });

    describe("acquire timeout", () => {
        test("a starved waiter rejects with the live snapshot embedded — counting itself among the waiting", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1, acquireTimeoutMs: 25 }, programmed.factory);

            await pool.acquire();

            const reason = await captureRejection(() => pool.acquire());

            expect(reason).toBeInstanceOf(ConnectionAcquireTimeoutError);

            const timeoutError = reason as ConnectionAcquireTimeoutError;
            expect(timeoutError.message).toContain("'primary' (write) pool timed out after 25ms");
            expect(timeoutError.message).toContain("1/1 connections in use, 0 creating, 1 callers waiting");
            expect(timeoutError.poolStats).toMatchObject({ inUse: 1, waiting: 1 });
        });
    });

    describe("drain", () => {
        test("waiters are rejected with fresh PoolClosedError instances and counted; held survivors are force-closed under a zero grace", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            await pool.acquire();
            const firstWaiter = observeAcquire(pool.acquire());
            const secondWaiter = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            const drainResult = await pool.drain(0);
            await Bun.sleep(0);

            expect(drainResult).toEqual({ rejectedWaiterCount: 2, forceClosedCount: 1 });
            expect(firstWaiter.rejection()).toBeInstanceOf(PoolClosedError);
            expect(secondWaiter.rejection()).toBeInstanceOf(PoolClosedError);
            expect(firstWaiter.rejection()).not.toBe(secondWaiter.rejection());
            expect(programmed.builtConnections[0].closeCount).toBe(1);
        });

        test("idle connections close immediately, are not force-closed, and never count as evictions", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 2 }, programmed.factory);

            const firstConnection = await pool.acquire();
            const secondConnection = await pool.acquire();
            await pool.release(firstConnection);
            await pool.release(secondConnection);

            const drainResult = await pool.drain(50);

            expect(drainResult).toEqual({ rejectedWaiterCount: 0, forceClosedCount: 0 });
            expect(programmed.builtConnections[0].closeCount).toBe(1);
            expect(programmed.builtConnections[1].closeCount).toBe(1);
            // Drain closes are shutdown, not pool policy — the
            // eviction counter stays untouched.
            expect(pool.stats().evictedTotal).toBe(0);
        });

        test("the grace wait resolves EARLY when the last in-use connection comes home — nothing is force-closed", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            const heldConnection = await pool.acquire();
            const drainStartedAt = performance.now();
            const drainPromise = pool.drain(500);

            await Bun.sleep(20);
            await pool.release(heldConnection);

            const drainResult = await drainPromise;
            const drainElapsedMs = performance.now() - drainStartedAt;

            expect(drainResult).toEqual({ rejectedWaiterCount: 0, forceClosedCount: 0 });
            expect(drainElapsedMs).toBeLessThan(300);
            expect(programmed.builtConnections[0].closeCount).toBe(1);
        });

        test("grace expiry force-closes the survivors, and a late release of a force-closed connection is a no-op", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            const heldConnection = await pool.acquire();

            const drainResult = await pool.drain(30);

            expect(drainResult).toEqual({ rejectedWaiterCount: 0, forceClosedCount: 1 });
            expect(programmed.builtConnections[0].closeCount).toBe(1);

            await pool.release(heldConnection);
            expect(programmed.builtConnections[0].closeCount).toBe(1);
        });

        test("the idle connections close CONCURRENTLY — N half-open sockets cost one close window, not N", async () => {
            // Every close is bounded at the adapter, so a serial pass
            // would pay that bound once per half-open socket before the
            // in-use grace window even opened.
            const factory = new ProgrammedConnectionFactory({ closeLatencyMs: 40 });
            const { pool } = buildPool({ max: 3 }, factory.factory);
            const connections = await Promise.all([pool.acquire(), pool.acquire(), pool.acquire()]);

            for (const connection of connections)
            {
                await pool.release(connection);
            }

            expect(pool.stats().idle).toBe(3);

            const drainStartedAt = performance.now();

            await pool.drain(0);

            expect(performance.now() - drainStartedAt).toBeLessThan(100);
            expect(factory.builtConnections.every((connection) => connection.closeCount === 1)).toBe(true);
        });

        test("a second drain reports zeros — idempotent shutdown", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            await pool.acquire();
            await pool.drain(0);

            expect(await pool.drain(0)).toEqual({ rejectedWaiterCount: 0, forceClosedCount: 0 });
        });

        test("acquiring from a drained pool fails loud with PoolClosedError", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({}, programmed.factory);

            await pool.drain(0);

            const reason = await captureRejection(() => pool.acquire());

            expect(reason).toBeInstanceOf(PoolClosedError);
            expect((reason as PoolClosedError).message).toContain("'primary' (write) database pool is closed");
        });

        test("a caller's creation completing AFTER the drain closes the new connection and rejects the caller", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            const acquireObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            const drainResult = await pool.drain(0);
            expect(drainResult).toEqual({ rejectedWaiterCount: 0, forceClosedCount: 0 });

            const lateConnection = programmed.pendingCreations[0].settleWithNewConnection();
            await Bun.sleep(0);

            expect(acquireObservation.outcome()).toBe("rejected");
            expect(acquireObservation.rejection()).toBeInstanceOf(PoolClosedError);
            expect(lateConnection.closeCount).toBe(1);
        });

        test("a waiter's REPLACEMENT creation completing after the drain is answered the same way — a taken waiter is never abandoned", async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory);

            const heldConnection = await pool.acquire();
            const waiterObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            programmed.deferCreations();
            programmed.builtConnections[0].simulateDeath();
            await pool.release(heldConnection);

            // The waiter has been taken out of the queue for its
            // replacement, so the drain finds nobody left to reject.
            const drainResult = await pool.drain(0);
            expect(drainResult).toEqual({ rejectedWaiterCount: 0, forceClosedCount: 0 });

            const lateReplacement = programmed.pendingCreations[0].settleWithNewConnection();
            await Bun.sleep(0);

            expect(waiterObservation.outcome()).toBe("rejected");
            expect(waiterObservation.rejection()).toBeInstanceOf(PoolClosedError);
            expect(lateReplacement.closeCount).toBe(1);
        });
    });

    describe("checkout ownership across the validation ping", () => {
        // Regression: the candidate popped for a checkout used to leave
        // BOTH ownership containers while its validation ping ran, so a
        // concurrent acquire under-read the pool across that await —
        // breaching `max` — and a drain completed without ever seeing
        // the connection. The checking-out container closes both holes.

        test("a candidate parked on its ping still counts against max — a second caller queues instead of opening a breach socket", async () => {
            let currentMonotonicMs = 0;
            const gated = gatedPingConnection();
            let creationCalls = 0;
            const factory: ConnectionFactory = async (): Promise<DriverConnection> =>
            {
                creationCalls += 1;

                return creationCalls === 1 ? gated.connection : new FakeDriverConnection();
            };
            const { pool } = buildPool({ max: 1, validatePingAfterIdleSeconds: 60 }, factory, {
                monotonicNowMs: (): number => currentMonotonicMs,
            });

            const seededConnection = await pool.acquire();
            await pool.release(seededConnection);
            currentMonotonicMs += 61_000;

            const pingParkedAcquire = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            // The candidate is mid-ping: owned, counted, and visible.
            expect(pool.stats()).toMatchObject({ size: 1, idle: 0, inUse: 0, checkingOut: 1 });

            const secondCaller = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            // Before the fix this caller saw size 0 and opened a second
            // socket on a max-1 pool. Now it queues.
            expect(creationCalls).toBe(1);
            expect(pool.stats()).toMatchObject({ size: 1, checkingOut: 1, waiting: 1 });

            gated.openPingGate();
            await Bun.sleep(0);

            expect(pingParkedAcquire.outcome()).toBe("resolved");
            expect(secondCaller.outcome()).toBe("pending");

            await pool.release(pingParkedAcquire.connection() as PooledConnection);
            await Bun.sleep(0);

            // The queued caller is served the same physical connection —
            // one socket, ever, on this max-1 pool.
            expect(secondCaller.outcome()).toBe("resolved");
            expect(secondCaller.connection()).toBe(pingParkedAcquire.connection());
            expect(creationCalls).toBe(1);
        });

        test("a drain during the ping is honoured on resume: the caller fails with PoolClosedError and the candidate is closed exactly once", async () => {
            let currentMonotonicMs = 0;
            const gated = gatedPingConnection();
            const factory: ConnectionFactory = async (): Promise<DriverConnection> => gated.connection;
            const { pool } = buildPool({ validatePingAfterIdleSeconds: 60 }, factory, {
                monotonicNowMs: (): number => currentMonotonicMs,
            });

            const seededConnection = await pool.acquire();
            await pool.release(seededConnection);
            currentMonotonicMs += 61_000;

            const pingParkedAcquire = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            // The drain must WAIT on the mid-checkout candidate — before
            // the fix the candidate was invisible and the drain returned
            // with the socket still live.
            let hasDrainResolved = false;
            const drainPromise = pool.drain(5_000).then((drainResult) =>
            {
                hasDrainResolved = true;

                return drainResult;
            });
            await Bun.sleep(0);
            expect(hasDrainResolved).toBe(false);

            gated.openPingGate();
            await Bun.sleep(0);

            expect(pingParkedAcquire.outcome()).toBe("rejected");
            expect(pingParkedAcquire.rejection()).toBeInstanceOf(PoolClosedError);
            expect(hasDrainResolved).toBe(true);
            expect((await drainPromise).forceClosedCount).toBe(0);
            expect(gated.underlying.closeCount).toBe(1);
        });

        test("when the drain's grace expires first, its force-close claims the candidate — the resumed checkout closes nothing twice", async () => {
            let currentMonotonicMs = 0;
            const gated = gatedPingConnection();
            const factory: ConnectionFactory = async (): Promise<DriverConnection> => gated.connection;
            const { pool } = buildPool({ validatePingAfterIdleSeconds: 60 }, factory, {
                monotonicNowMs: (): number => currentMonotonicMs,
            });

            const seededConnection = await pool.acquire();
            await pool.release(seededConnection);
            currentMonotonicMs += 61_000;

            const pingParkedAcquire = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            const drainResult = await pool.drain(10);

            // Grace expired with the ping still parked: the force-close
            // owns the candidate and counts it.
            expect(drainResult.forceClosedCount).toBe(1);
            expect(gated.underlying.closeCount).toBe(1);

            gated.openPingGate();
            await Bun.sleep(0);

            // The resumed checkout finds the candidate already claimed:
            // it fails loud without a second teardown.
            expect(pingParkedAcquire.outcome()).toBe("rejected");
            expect(pingParkedAcquire.rejection()).toBeInstanceOf(PoolClosedError);
            expect(gated.underlying.closeCount).toBe(1);
        });

        test("a drain landing while the idle walk tears down a dead candidate rejects the caller with PoolClosedError, never a queue timeout", async () => {
            const gated = gatedCloseConnection();
            const factory: ConnectionFactory = async (): Promise<DriverConnection> => gated.connection;
            const { pool } = buildPool({ acquireTimeoutMs: 30 }, factory);

            const seededConnection = await pool.acquire();
            await pool.release(seededConnection);
            gated.underlying.simulateDeath();

            // The acquire pops the dead candidate and parks on its
            // gated teardown.
            const walkParkedAcquire = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            const drainResult = await pool.drain(0);
            expect(drainResult).toEqual({ rejectedWaiterCount: 0, forceClosedCount: 0 });

            gated.openCloseGate();
            await Bun.sleep(0);

            // Before the fix the caller parked in the already-swept
            // queue and burned the full acquire window before failing
            // with a timeout. Now it fails loud immediately.
            expect(walkParkedAcquire.outcome()).toBe("rejected");
            expect(walkParkedAcquire.rejection()).toBeInstanceOf(PoolClosedError);
            expect(pool.stats()).toMatchObject({ waiting: 0 });
        });
    });

    describe("the validation ping races the acquire window", () => {
        // Regression: the checkout validation ping was an unbounded
        // await — on a half-open socket (NAT idle eviction, peer
        // reset, laptop sleep) the probe blocks on TCP retransmission
        // until the OS gives up, wedging the acquire for minutes past
        // `acquireTimeoutMs` while the candidate consumed a slot
        // against `max`. The ping now races the acquire's remaining
        // window, the same shape as creations.

        test("a wedged ping is a failed validation: the candidate is destroyed at the deadline and the caller gets a fresh connection", async () => {
            let currentMonotonicMs = 0;
            const gated = gatedPingConnection();
            let creationCalls = 0;
            const factory: ConnectionFactory = async (): Promise<DriverConnection> =>
            {
                creationCalls += 1;

                return creationCalls === 1 ? gated.connection : new FakeDriverConnection();
            };
            const { pool, maintenanceFailures } = buildPool(
                { validatePingAfterIdleSeconds: 60, acquireTimeoutMs: 40 },
                factory,
                { monotonicNowMs: (): number => currentMonotonicMs }
            );

            const seededConnection = await pool.acquire();
            await pool.release(seededConnection);
            currentMonotonicMs += 61_000;

            // The gate never opens — the probe wedges exactly as one
            // written into a half-open socket does. The race expires,
            // the candidate is destroyed, and the walk falls through to
            // a fresh creation: the acquire SETTLES instead of
            // stalling.
            const acquiredConnection = await pool.acquire();

            expect(creationCalls).toBe(2);
            expect(pool.stats()).toMatchObject({ size: 1, inUse: 1, checkingOut: 0, evictedTotal: 1 });
            expect(gated.underlying.closeCount).toBe(1);
            expect(maintenanceFailures).toHaveLength(1);
            expect(String(maintenanceFailures[0])).toContain("did not settle within the acquire's remaining");

            // The abandoned probe is absorbed, never floated: when the
            // wedge finally settles (rejecting — its socket was torn
            // down), the rejection lands in the maintenance report, not
            // as an unhandled rejection.
            gated.openPingGate();
            await Bun.sleep(0);
            expect(maintenanceFailures).toHaveLength(2);

            await pool.release(acquiredConnection);
        });

        test("a spent window at a deeper long-idle candidate stops the walk: the unprobed candidate returns to idle and the acquire times out", async () => {
            let currentMonotonicMs = 0;
            const gated = gatedPingConnection();
            const innocentUnderlying = new FakeDriverConnection();
            let creationCalls = 0;
            const factory: ConnectionFactory = async (): Promise<DriverConnection> =>
            {
                creationCalls += 1;

                return creationCalls === 1 ? innocentUnderlying : gated.connection;
            };
            const { pool } = buildPool(
                { validatePingAfterIdleSeconds: 60, acquireTimeoutMs: 40 },
                factory,
                { monotonicNowMs: (): number => currentMonotonicMs }
            );

            // Two idle candidates. The walk pops most-recent-first, so
            // the gated connection (released second) is probed first and
            // the innocent one sits deeper — where every candidate has
            // idled even longer.
            const firstConnection = await pool.acquire();
            const secondConnection = await pool.acquire();
            await pool.release(firstConnection);
            await pool.release(secondConnection);
            currentMonotonicMs += 61_000;

            const walkingAcquire = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            // While the first candidate's ping is parked, the clock
            // passes the acquire's deadline — so when the race expires
            // and the walk reaches the deeper candidate, the window is
            // spent.
            currentMonotonicMs += 41;
            await Bun.sleep(60);

            expect(walkingAcquire.outcome()).toBe("rejected");
            expect(walkingAcquire.rejection()).toBeInstanceOf(ConnectionAcquireTimeoutError);

            // The wedged candidate was destroyed; the unprobed one was
            // neither probed nor destroyed — it is back in the idle set
            // for the next caller.
            expect(pool.stats()).toMatchObject({ idle: 1, checkingOut: 0, evictedTotal: 1 });
            expect(innocentUnderlying.pingCount).toBe(0);
        });

        test("after the walk spends part of the window, a creation races the REMAINDER — never a fresh acquireTimeoutMs", async () => {
            let currentMonotonicMs = 0;
            const underlying = new FakeDriverConnection();
            let creationCalls = 0;

            // The failing ping advances the shared clock by 60 of the
            // acquire's 100ms — the creation that follows must race the
            // remaining 40, so a creation taking a real 60ms loses.
            // Under a fresh-window regression it would win with time to
            // spare.
            const clockSpendingPingConnection: DriverConnection = {
                execute: (statement) => underlying.execute(statement),
                executeRaw: (sqlText) => underlying.executeRaw(sqlText),
                openCursor: (statement, batchSize) => underlying.openCursor(statement, batchSize),
                ping: async (): Promise<void> =>
                {
                    currentMonotonicMs += 60;
                    throw new Error("connection reset by peer");
                },
                onDeath: (notifyDeath): void =>
                {
                    underlying.onDeath(notifyDeath);
                },
                isEncrypted: () => underlying.isEncrypted(),
                resetSession: () => underlying.resetSession(),
                close: () => underlying.close(),
            };
            const factory: ConnectionFactory = async (): Promise<DriverConnection> =>
            {
                creationCalls += 1;

                if (creationCalls === 1)
                {
                    return clockSpendingPingConnection;
                }

                await Bun.sleep(60);

                return new FakeDriverConnection();
            };
            const { pool, maintenanceFailures } = buildPool(
                { validatePingAfterIdleSeconds: 60, acquireTimeoutMs: 100 },
                factory,
                { monotonicNowMs: (): number => currentMonotonicMs }
            );

            const seededConnection = await pool.acquire();
            await pool.release(seededConnection);
            currentMonotonicMs += 61_000;

            const timedOutRejection = await captureRejection(() => pool.acquire());

            expect(timedOutRejection).toBeInstanceOf(ConnectionAcquireTimeoutError);
            expect(maintenanceFailures.some((failure) => String(failure).includes("connection reset by peer"))).toBe(true);

            // The late creation is absorbed, never leaked: once it
            // settles it parks idle for the next caller.
            await Bun.sleep(40);
            expect(pool.stats()).toMatchObject({ idle: 1, evictedTotal: 1 });
        });
    });

    describe("creation bounded by the acquire window", () => {
        // Regression: the `size < max` path used to run the driver
        // connect with NO deadline anywhere in the chain, so a caller
        // hitting an unreachable host blocked for the OS TCP timeout
        // (minutes) instead of `acquireTimeoutMs` — and a waiter served
        // by a replacement creation silently lost the deadline it had
        // queued with.

        test("a stalled creation rejects the caller at acquireTimeoutMs with the creating gauge in the message", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();
            const { pool } = buildPool({ acquireTimeoutMs: 30 }, programmed.factory);

            const rejection = await captureRejection(() => pool.acquire());

            expect(rejection).toBeInstanceOf(ConnectionAcquireTimeoutError);
            const timeoutError = rejection as ConnectionAcquireTimeoutError;
            expect(timeoutError.message).toContain("timed out after 30ms");
            expect(timeoutError.message).toContain("0/10 connections in use, 1 creating, 0 callers waiting");
            expect(timeoutError.poolStats.creating).toBe(1);
        });

        test("a connection arriving after its caller timed out is absorbed as idle capacity, never wasted or leaked", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();
            const { pool, maintenanceFailures } = buildPool({ acquireTimeoutMs: 30 }, programmed.factory);

            await captureRejection(() => pool.acquire());

            const lateConnection = programmed.pendingCreations[0].settleWithNewConnection();
            await Bun.sleep(0);

            expect(pool.stats()).toMatchObject({ size: 1, idle: 1, creating: 0, createdTotal: 1 });
            expect(lateConnection.closeCount).toBe(0);
            expect(maintenanceFailures).toEqual([]);

            // The absorbed socket serves the next caller warm — no new
            // creation needed.
            const reusingCaller = await pool.acquire();
            expect(programmed.creationCount).toBe(1);
            await pool.release(reusingCaller);
        });

        test("a late-arriving connection serves the next queued waiter directly", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();
            const { pool } = buildPool({ max: 1, acquireTimeoutMs: 30 }, programmed.factory);

            await captureRejection(() => pool.acquire());

            // The in-flight creation still claims the max-1 capacity, so
            // this caller queues rather than starting a second creation.
            const queuedCaller = observeAcquire(pool.acquire());
            await Bun.sleep(0);
            expect(programmed.creationCount).toBe(1);

            programmed.pendingCreations[0].settleWithNewConnection();
            await Bun.sleep(0);

            expect(queuedCaller.outcome()).toBe("resolved");
            expect(pool.stats()).toMatchObject({ inUse: 1, acquiredTotal: 1, createdTotal: 1 });
        });

        test("a late-arriving connection after a drain is closed, never parked", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();
            const { pool } = buildPool({ acquireTimeoutMs: 30 }, programmed.factory);

            await captureRejection(() => pool.acquire());
            await pool.drain(0);

            const lateConnection = programmed.pendingCreations[0].settleWithNewConnection();
            await Bun.sleep(0);

            expect(lateConnection.closeCount).toBe(1);
            expect(pool.stats()).toMatchObject({ size: 0, idle: 0 });
        });

        test("a creation failing after its caller timed out is reported as maintenance — the failure still has somewhere to land", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();
            const { pool, maintenanceFailures } = buildPool({ acquireTimeoutMs: 30 }, programmed.factory);

            await captureRejection(() => pool.acquire());

            const lateFailure = new Error("the backend answered after the caller gave up");
            programmed.pendingCreations[0].failWith(lateFailure);
            await Bun.sleep(0);

            expect(maintenanceFailures).toEqual([lateFailure]);
        });

        test("a waiter served at the edge of its window gets no fresh budget: a spent deadline rejects before any creation starts", async () => {
            let currentMonotonicMs = 0;
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory, {
                monotonicNowMs: (): number => currentMonotonicMs,
            });

            const heldConnection = await pool.acquire();
            const waiterObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            // Teleport past the waiter's whole window, then free
            // capacity via an eviction so the waiter is taken for a
            // replacement with nothing left of its budget.
            currentMonotonicMs += 10_001;
            programmed.builtConnections[0].simulateDeath();
            await pool.release(heldConnection);
            await Bun.sleep(0);

            expect(waiterObservation.outcome()).toBe("rejected");
            expect(waiterObservation.rejection()).toBeInstanceOf(ConnectionAcquireTimeoutError);
            // The spent window rejected BEFORE opening a socket.
            expect(programmed.creationCount).toBe(1);
        });

        test("a waiter's replacement creation races the REMAINDER of its window, not a fresh one", async () => {
            let currentMonotonicMs = 0;
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ max: 1 }, programmed.factory, {
                monotonicNowMs: (): number => currentMonotonicMs,
            });

            const heldConnection = await pool.acquire();
            const waiterObservation = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            // 10ms of the waiter's 10s window remains when it is served;
            // the replacement creation is parked, so that remainder is
            // what expires.
            currentMonotonicMs += 9_990;
            programmed.deferCreations();
            programmed.builtConnections[0].simulateDeath();
            await pool.release(heldConnection);
            await Bun.sleep(50);

            expect(waiterObservation.outcome()).toBe("rejected");
            expect(waiterObservation.rejection()).toBeInstanceOf(ConnectionAcquireTimeoutError);

            // The replacement that eventually lands is absorbed idle.
            programmed.pendingCreations[0].settleWithNewConnection();
            await Bun.sleep(0);
            expect(pool.stats()).toMatchObject({ idle: 1, size: 1 });
        });
    });

    describe("drain force-close vs a late release", () => {
        test("a connection released while the force-close loop is mid-teardown is closed once — by the release, never again by the loop", async () => {
            // Regression: the force-close loop iterates a snapshot taken
            // before its first await, so a release landing during a
            // gated close used to see its connection closed twice and
            // counted as force-closed even though it came home.
            const gated = gatedCloseConnection();
            let creationCalls = 0;
            const factory: ConnectionFactory = async (): Promise<DriverConnection> =>
            {
                creationCalls += 1;

                return creationCalls === 1 ? gated.connection : new FakeDriverConnection();
            };
            const { pool } = buildPool({}, factory);

            // The first acquire holds the gated connection; the drain's
            // force-close will claim it, so the test never releases it.
            await pool.acquire();
            const plainHolder = await pool.acquire();
            const plainUnderlying = (plainHolder as PooledConnection).driverConnection as FakeDriverConnection;

            const drainPromise = pool.drain(10);
            // Let the grace expire so the force-close loop starts and
            // parks on the gated close.
            await Bun.sleep(25);

            await pool.release(plainHolder);
            expect(plainUnderlying.closeCount).toBe(1);

            gated.openCloseGate();
            const drainResult = await drainPromise;

            // Only the gated survivor was force-closed; the released
            // connection was not touched a second time.
            expect(drainResult.forceClosedCount).toBe(1);
            expect(plainUnderlying.closeCount).toBe(1);
        });
    });

    describe("session hygiene at release — resetSessionOnRelease", () => {
        test('"auto" resets a DIRTIED connection at release, clears the record, and a later clean release resets nothing', async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool, maintenanceFailures } = buildPool(
                { resetSessionOnRelease: "auto" },
                programmed.factory
            );

            const dirtiedConnection = await pool.acquire();
            dirtiedConnection.markSessionDirty();
            await pool.release(dirtiedConnection);

            const underlying = programmed.builtConnections[0];
            expect(underlying?.sessionResetCount).toBe(1);
            expect(dirtiedConnection.isSessionDirty).toBe(false);

            // The SAME physical connection released clean pays nothing.
            const reusedConnection = await pool.acquire();
            expect(reusedConnection).toBe(dirtiedConnection);
            await pool.release(reusedConnection);
            expect(underlying?.sessionResetCount).toBe(1);

            expect(maintenanceFailures).toEqual([]);
            await pool.drain(100);
        });

        test('"auto" never resets a clean connection — the hot path pays no extra round trip', async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ resetSessionOnRelease: "auto" }, programmed.factory);

            const cleanConnection = await pool.acquire();
            await pool.release(cleanConnection);

            expect(programmed.builtConnections[0]?.sessionResetCount).toBe(0);
            await pool.drain(100);
        });

        test('"always" resets every release, dirty or not', async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ resetSessionOnRelease: "always" }, programmed.factory);

            const firstUse = await pool.acquire();
            await pool.release(firstUse);
            const secondUse = await pool.acquire();
            await pool.release(secondUse);

            expect(programmed.builtConnections[0]?.sessionResetCount).toBe(2);
            await pool.drain(100);
        });

        test('"off" never resets — a dirtied connection returns to the pool carrying its state', async () => {
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildPool({ resetSessionOnRelease: "off" }, programmed.factory);

            const dirtiedConnection = await pool.acquire();
            dirtiedConnection.markSessionDirty();
            await pool.release(dirtiedConnection);

            expect(programmed.builtConnections[0]?.sessionResetCount).toBe(0);
            expect(dirtiedConnection.isSessionDirty).toBe(true);
            await pool.drain(100);
        });

        test("a FAILED reset evicts the connection — a session whose state cannot be wiped never re-enters circulation", async () => {
            const programmed = new ProgrammedConnectionFactory(undefined, (fakeConnection) =>
            {
                fakeConnection.scriptResetSessionFailure(new Error("discard refused"));
            });
            const { pool, maintenanceFailures } = buildPool(
                { resetSessionOnRelease: "always", max: 1 },
                programmed.factory
            );

            const doomedConnection = await pool.acquire();
            await pool.release(doomedConnection);

            expect(pool.stats().evictedTotal).toBe(1);
            expect(maintenanceFailures).toHaveLength(1);

            // The report names WHAT failed and what the pool did about
            // it — a maintenance-log reader should never have to guess
            // that a bare driver error was a session reset at release —
            // and carries the driver's own failure as cause.
            const reportedFailure = maintenanceFailures[0] as Error;
            expect(reportedFailure.message).toContain("Resetting the session state on a released 'primary' (write) connection failed");
            expect(reportedFailure.message).toContain("evicted");
            expect(reportedFailure.message).toContain("discard refused");
            expect((reportedFailure.cause as Error).message).toBe("discard refused");

            // The pool healed: the next acquire builds a fresh physical
            // connection rather than serving the unwipeable one.
            const replacementConnection = await pool.acquire();
            expect(programmed.builtConnections).toHaveLength(2);
            await pool.release(replacementConnection);
            await pool.drain(100);
        });
    });

    describe("release ownership across the session reset", () => {
        // Regression: the release-time reset used to await while the
        // connection was in NO ownership container (deleted from
        // in-use, not yet idle), so a concurrent acquire under-read
        // `currentSize()` past `max` and a racing drain returned while
        // the socket was still live. The checking-out container closes
        // both holes — the same mechanism a checkout's validation ping
        // uses.

        test("a connection mid-reset still counts against max — a concurrent caller queues instead of opening a breach socket", async () => {
            const gated = gatedResetConnection();
            let creationCalls = 0;
            const factory: ConnectionFactory = async (): Promise<DriverConnection> =>
            {
                creationCalls += 1;

                return creationCalls === 1 ? gated.connection : new FakeDriverConnection();
            };
            const { pool } = buildPool({ max: 1, resetSessionOnRelease: "always" }, factory);

            const dirtyBorrow = await pool.acquire();
            const releasePromise = pool.release(dirtyBorrow);
            await Bun.sleep(0);

            // Mid-reset: owned, counted, and visible.
            expect(pool.stats()).toMatchObject({ size: 1, idle: 0, inUse: 0, checkingOut: 1 });

            const secondCaller = observeAcquire(pool.acquire());
            await Bun.sleep(0);

            // Before the fix this caller saw size 0 and opened a second
            // socket on a max-1 pool. Now it queues.
            expect(creationCalls).toBe(1);
            expect(pool.stats()).toMatchObject({ size: 1, checkingOut: 1, waiting: 1 });

            gated.openResetGate();
            await releasePromise;
            await Bun.sleep(0);

            // The queued caller is served the freshly reset connection —
            // one socket, ever, on this max-1 pool.
            expect(secondCaller.outcome()).toBe("resolved");
            expect(secondCaller.connection()).toBe(dirtyBorrow);
            expect(creationCalls).toBe(1);
            expect(gated.underlying.sessionResetCount).toBe(1);

            await pool.release(secondCaller.connection() as PooledConnection);
            await pool.drain(100);
        });

        test("under contention the waiter is handed the connection only AFTER its reset completes — never a session still carrying state", async () => {
            const gated = gatedResetConnection();
            let creationCalls = 0;
            const factory: ConnectionFactory = async (): Promise<DriverConnection> =>
            {
                creationCalls += 1;

                return creationCalls === 1 ? gated.connection : new FakeDriverConnection();
            };
            const { pool } = buildPool({ max: 1, resetSessionOnRelease: "auto" }, factory);

            const dirtyBorrow = await pool.acquire();
            dirtyBorrow.markSessionDirty();

            const waiterService = observeAcquire(pool.acquire());
            await Bun.sleep(0);
            expect(waiterService.outcome()).toBe("pending");

            const releasePromise = pool.release(dirtyBorrow);
            await Bun.sleep(0);

            // The reset gates the hand-off: with a waiter already
            // queued, running the reset after `takeNextWaiter()` would
            // hand over a session still carrying the previous
            // borrower's state — the waiter must stay parked until the
            // wipe completes.
            expect(waiterService.outcome()).toBe("pending");
            expect(gated.underlying.sessionResetCount).toBe(0);

            gated.openResetGate();
            await releasePromise;
            await Bun.sleep(0);

            expect(waiterService.outcome()).toBe("resolved");
            expect(waiterService.connection()).toBe(dirtyBorrow);
            expect(gated.underlying.sessionResetCount).toBe(1);
            expect(dirtyBorrow.isSessionDirty).toBe(false);
            expect(creationCalls).toBe(1);

            await pool.release(waiterService.connection() as PooledConnection);
            await pool.drain(100);
        });

        test("a drain during the reset waits for it, and the connection closes exactly once — by the resumed release", async () => {
            const gated = gatedResetConnection();
            const factory: ConnectionFactory = async (): Promise<DriverConnection> => gated.connection;
            const { pool } = buildPool({ resetSessionOnRelease: "always" }, factory);

            const borrowed = await pool.acquire();
            const releasePromise = pool.release(borrowed);
            await Bun.sleep(0);

            // The drain must WAIT on the mid-reset connection — before
            // the fix it was outside every container the drain counts,
            // so the drain returned with the round trip still in
            // flight.
            let hasDrainResolved = false;
            const drainPromise = pool.drain(5_000).then((drainResult) =>
            {
                hasDrainResolved = true;

                return drainResult;
            });
            await Bun.sleep(0);
            expect(hasDrainResolved).toBe(false);

            gated.openResetGate();
            await releasePromise;
            await Bun.sleep(0);

            expect(hasDrainResolved).toBe(true);
            expect((await drainPromise).forceClosedCount).toBe(0);
            expect(gated.underlying.closeCount).toBe(1);
        });

        test("when the drain's grace expires first, its force-close claims the connection — the resumed release touches nothing twice", async () => {
            const gated = gatedResetConnection();
            const factory: ConnectionFactory = async (): Promise<DriverConnection> => gated.connection;
            const { pool, maintenanceFailures } = buildPool({ resetSessionOnRelease: "always" }, factory);

            const borrowed = await pool.acquire();
            const releasePromise = pool.release(borrowed);
            await Bun.sleep(0);

            const drainResult = await pool.drain(10);

            // Grace expired with the reset still parked: the
            // force-close owns the connection and counts it.
            expect(drainResult.forceClosedCount).toBe(1);
            expect(gated.underlying.closeCount).toBe(1);

            gated.openResetGate();
            await releasePromise;

            // The resumed release finds the connection already claimed:
            // no second teardown, no eviction bookkeeping — and the
            // reset that failed on the closed socket is reported as
            // maintenance, naming what it was.
            expect(gated.underlying.closeCount).toBe(1);
            expect(pool.stats()).toMatchObject({ size: 0, evictedTotal: 0 });
            expect(maintenanceFailures).toHaveLength(1);
            expect((maintenanceFailures[0] as Error).message).toContain("Resetting the session state");
        });
    });
});
