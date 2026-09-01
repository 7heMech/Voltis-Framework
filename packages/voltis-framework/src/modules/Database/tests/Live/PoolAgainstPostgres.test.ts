import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ConnectionAcquireTimeoutError } from "@voltis/modules/Database/Errors/ConnectionAcquireTimeoutError";
import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { PoolClosedError } from "@voltis/modules/Database/Errors/PoolClosedError";
import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { PooledConnection } from "@voltis/modules/Database/Pool/PooledConnection";
import type { ResolvedPoolConfig } from "@voltis/modules/Database/Types/ResolvedPoolConfig";

/**
 * The pool proven over real backends: the cap observed in
 * pg_stat_activity, healing after server-side terminations, waiter
 * attribution, reaper retirement and backfill against real sockets,
 * and drain leaving the server at its baseline. Pools use distinct
 * application_name values so the server's own view can be counted.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

const BASE_POOL_CONFIG: ResolvedPoolConfig = {
    min: 0,
    max: 10,
    acquireTimeoutMs: 10_000,
    idleTimeoutSeconds: 60,
    maxLifetimeSeconds: 1_800,
    validatePingAfterIdleSeconds: 60,
    resetSessionOnRelease: "off",
};

function buildLivePool(
    applicationName: string,
    overrides: Partial<ResolvedPoolConfig>,
    reaperIntervalMs?: number,
    portOverride?: number
): { pool: ConnectionPool; maintenanceFailures: unknown[] }
{
    const maintenanceFailures: unknown[] = [];
    const pool = new ConnectionPool(
        applicationName,
        ConnectionSide.Write,
        { ...BASE_POOL_CONFIG, ...overrides },
        () => harness.openConnection({
            applicationName,
            ...(portOverride === undefined ? {} : { port: portOverride }),
        }),
        (failure: unknown): void =>
        {
            maintenanceFailures.push(failure);
        },
        reaperIntervalMs === undefined ? undefined : { reaperIntervalMs }
    );

    return { pool, maintenanceFailures };
}

async function backendCount(applicationName: string): Promise<number>
{
    const result = await harness.adminExecute(
        "select count(*) as session_count from pg_stat_activity where application_name = $1",
        [applicationName]
    );

    return Number(result.rows[0]?.["session_count"]);
}

async function waitUntil(hasHappened: () => boolean | Promise<boolean>, description: string): Promise<void>
{
    const deadline = performance.now() + 3_000;

    while (performance.now() < deadline)
    {
        if (await hasHappened())
        {
            return;
        }

        await Bun.sleep(10);
    }

    throw new Error(`Timed out waiting until ${description}.`);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () => {
    await harness.stop();
});

describe("ConnectionPool against voltis_test", () => {
    liveTest("the max cap holds under eight concurrent callers, the server agrees, and warm acquires reuse LIFO", async () => {
        const { pool, maintenanceFailures } = buildLivePool("voltis-live-pool-cap", { max: 3 });
        const seenConnections = new Set<PooledConnection>();
        let midLoadBackends = -1;

        const callers = Array.from({ length: 8 }, async () =>
        {
            const pooled = await pool.acquire();

            try
            {
                seenConnections.add(pooled);
                await pooled.driverConnection.execute({ text: "select pg_sleep(0.15)", parameters: [] });
            }
            finally
            {
                await pool.release(pooled);
            }
        });
        const midLoadSample = (async (): Promise<void> =>
        {
            await Bun.sleep(120);
            midLoadBackends = await backendCount("voltis-live-pool-cap");
        })();

        await Promise.all([...callers, midLoadSample]);

        const statsAfterLoad = pool.stats();
        expect(seenConnections.size).toBeLessThanOrEqual(3);
        expect(midLoadBackends).toBeGreaterThanOrEqual(1);
        expect(midLoadBackends).toBeLessThanOrEqual(3);
        expect(statsAfterLoad.acquiredTotal).toBe(8);
        expect(statsAfterLoad.createdTotal).toBe(seenConnections.size);
        expect(statsAfterLoad.inUse).toBe(0);
        expect(statsAfterLoad.idle).toBe(statsAfterLoad.size);

        const warmReacquire = await pool.acquire();
        expect(pool.stats().createdTotal).toBe(statsAfterLoad.createdTotal);
        expect(warmReacquire.useCount).toBeGreaterThanOrEqual(2);
        await pool.release(warmReacquire);

        await pool.drain(1_000);
        expect(maintenanceFailures).toEqual([]);
    });

    liveTest("a server-side kill of an idle backend heals at the checkout boundary — evicted and replaced with a fresh pid", async () => {
        const { pool } = buildLivePool("voltis-live-pool-heal", { max: 1 });

        const firstConnection = await pool.acquire();
        const firstPid = await harness.backendPidOf(firstConnection.driverConnection);
        await pool.release(firstConnection);

        await harness.terminateBackend(firstPid);
        await waitUntil(
            () => firstConnection.state === PooledConnectionState.Dead,
            "the killed backend's death is announced client-side"
        );

        const replacementConnection = await pool.acquire();
        const replacementPid = await harness.backendPidOf(replacementConnection.driverConnection);

        expect(replacementPid).not.toBe(firstPid);
        expect(pool.stats()).toMatchObject({ evictedTotal: 1, createdTotal: 2 });

        await pool.release(replacementConnection);
        await pool.drain(1_000);
    });

    liveTest("a starved acquire times out with the live snapshot in the message", async () => {
        const { pool } = buildLivePool("voltis-live-pool-timeout", { max: 1, acquireTimeoutMs: 300 });
        const heldConnection = await pool.acquire();

        let observedRejection: unknown = null;

        try
        {
            await pool.acquire();
        }
        catch (thrown)
        {
            observedRejection = thrown;
        }

        expect(observedRejection).toBeInstanceOf(ConnectionAcquireTimeoutError);

        const timeoutError = observedRejection as ConnectionAcquireTimeoutError;
        expect(timeoutError.message).toContain("'voltis-live-pool-timeout' (write) pool timed out after 300ms");
        expect(timeoutError.message).toContain("1/1 connections in use, 0 creating, 1 callers waiting");

        await pool.release(heldConnection);
        await pool.drain(1_000);
    });

    liveTest("waiters are served in FIFO order as capacity comes home", async () => {
        const { pool } = buildLivePool("voltis-live-pool-fifo", { max: 1 });
        const serviceOrder: string[] = [];

        const heldConnection = await pool.acquire();
        const secondCaller = pool.acquire().then(async (pooled) =>
        {
            serviceOrder.push("second caller");
            await Bun.sleep(30);
            await pool.release(pooled);
        });
        await Bun.sleep(20);
        const thirdCaller = pool.acquire().then(async (pooled) =>
        {
            serviceOrder.push("third caller");
            await pool.release(pooled);
        });
        await Bun.sleep(20);

        await pool.release(heldConnection);
        await Promise.all([secondCaller, thirdCaller]);

        expect(serviceOrder).toEqual(["second caller", "third caller"]);
        await pool.drain(1_000);
    });

    liveTest("a connection killed while checked out is destroyed at release and its waiter gets a fresh backend", async () => {
        const { pool } = buildLivePool("voltis-live-pool-deadhand", { max: 1 });

        const heldConnection = await pool.acquire();
        const heldPid = await harness.backendPidOf(heldConnection.driverConnection);

        const waiterPromise = pool.acquire();
        await Bun.sleep(20);

        await harness.terminateBackend(heldPid);
        await waitUntil(
            () => heldConnection.state === PooledConnectionState.Dead,
            "the killed backend's death is announced client-side"
        );

        await pool.release(heldConnection);
        const replacementConnection = await waiterPromise;
        const replacementPid = await harness.backendPidOf(replacementConnection.driverConnection);

        expect(replacementPid).not.toBe(heldPid);
        expect(pool.stats().evictedTotal).toBe(1);

        await pool.release(replacementConnection);
        await pool.drain(1_000);
    });

    liveTest("the reaper retires idle connections down to min, and the server's backend count agrees", async () => {
        const { pool, maintenanceFailures } = buildLivePool(
            "voltis-live-pool-reap-idle",
            { min: 1, max: 3, idleTimeoutSeconds: 1, validatePingAfterIdleSeconds: 3_600 },
            200
        );

        const heldConnections = await Promise.all([pool.acquire(), pool.acquire(), pool.acquire()]);

        for (const pooled of heldConnections)
        {
            await pool.release(pooled);
        }

        expect(pool.stats().idle).toBe(3);

        // The three idles cross the 1s idle threshold, then a 200ms
        // reaper tick retires the two above min.
        await waitUntil(() => pool.stats().size === 1, "the reaper has retired the surplus idles");

        expect(pool.stats()).toMatchObject({ size: 1, idle: 1, evictedTotal: 2 });
        expect(await backendCount("voltis-live-pool-reap-idle")).toBe(1);
        expect(maintenanceFailures).toEqual([]);

        await pool.drain(1_000);
    });

    liveTest("a lifetime-expired idle is retired and the backfill restores min with a fresh backend", async () => {
        const { pool, maintenanceFailures } = buildLivePool(
            "voltis-live-pool-reap-life",
            { min: 1, max: 2, idleTimeoutSeconds: 3_600, maxLifetimeSeconds: 1, validatePingAfterIdleSeconds: 3_600 },
            200
        );

        const firstConnection = await pool.acquire();
        const firstPid = await harness.backendPidOf(firstConnection.driverConnection);
        await pool.release(firstConnection);

        await waitUntil(() => pool.stats().evictedTotal === 1, "the lifetime-expired idle has been retired");
        await waitUntil(() => pool.stats().size === 1, "the backfill has restored min");

        expect(pool.stats().createdTotal).toBe(2);

        const backfilledConnection = await pool.acquire();
        const backfilledPid = await harness.backendPidOf(backfilledConnection.driverConnection);

        expect(backfilledPid).not.toBe(firstPid);
        expect(maintenanceFailures).toEqual([]);

        await pool.release(backfilledConnection);
        await pool.drain(1_000);
    });

    liveTest("an unreachable target rejects the acquiring caller, while backfill failures go to the maintenance callback", async () => {
        const { pool, maintenanceFailures } = buildLivePool(
            "voltis-live-pool-unreachable",
            { min: 1, max: 2 },
            200,
            1
        );

        let observedRejection: unknown = null;

        try
        {
            await pool.acquire();
        }
        catch (thrown)
        {
            observedRejection = thrown;
        }

        expect(observedRejection).toBeInstanceOf(ConnectionFailedError);

        await waitUntil(() => maintenanceFailures.length >= 1, "a reaper backfill failure has been reported");
        expect(maintenanceFailures[0]).toBeInstanceOf(ConnectionFailedError);

        await pool.drain(100);
    });

    liveTest("drain rejects waiters, lets in-flight work come home, force-closes the rest, and the server returns to baseline", async () => {
        const { pool } = buildLivePool("voltis-live-pool-drain", { max: 2 });

        const comingHomeConnection = await pool.acquire();
        const heldForeverConnection = await pool.acquire();
        const rejectedWaiterOutcome = pool.acquire().then(
            () => "resolved" as const,
            (rejection: unknown) => rejection
        );
        await Bun.sleep(20);

        const comingHomeWork = (async (): Promise<void> =>
        {
            await comingHomeConnection.driverConnection.execute({ text: "select pg_sleep(0.25)", parameters: [] });
            await pool.release(comingHomeConnection);
        })();

        const drainResult = await pool.drain(800);
        await comingHomeWork;

        expect(drainResult).toEqual({ rejectedWaiterCount: 1, forceClosedCount: 1 });
        expect(await rejectedWaiterOutcome).toBeInstanceOf(PoolClosedError);

        let postDrainRejection: unknown = null;

        try
        {
            await pool.acquire();
        }
        catch (thrown)
        {
            postDrainRejection = thrown;
        }

        expect(postDrainRejection).toBeInstanceOf(PoolClosedError);

        await pool.release(heldForeverConnection);
        await waitUntil(
            async () => (await backendCount("voltis-live-pool-drain")) === 0,
            "every pool backend has left pg_stat_activity"
        );
    });
});
