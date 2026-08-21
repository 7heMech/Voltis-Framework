import { describe, expect, test } from "bun:test";

import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";
import { ProgrammedConnectionFactory } from "@voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import type { ResolvedPoolConfig } from "@voltis/modules/Database/Types/ResolvedPoolConfig";

const BASE_POOL_CONFIG: ResolvedPoolConfig = {
    min: 0,
    max: 10,
    acquireTimeoutMs: 10_000,
    idleTimeoutSeconds: 60,
    maxLifetimeSeconds: 1_800,
    validatePingAfterIdleSeconds: 60,
};

/** A hand-cranked monotonic clock: ages move only when a test says so. */
function fakeClock(): { now: () => number; advanceSeconds: (secondsToAdvance: number) => void }
{
    let currentMonotonicMs = 0;

    return {
        now: (): number => currentMonotonicMs,
        advanceSeconds: (secondsToAdvance: number): void =>
        {
            currentMonotonicMs += secondsToAdvance * 1_000;
        },
    };
}

function buildMaintainedPool(
    overrides: Partial<ResolvedPoolConfig>,
    programmed: ProgrammedConnectionFactory,
    clock: { now: () => number }
): { pool: ConnectionPool; maintenanceFailures: unknown[] }
{
    const maintenanceFailures: unknown[] = [];
    const pool = new ConnectionPool(
        "primary",
        ConnectionSide.Write,
        { ...BASE_POOL_CONFIG, ...overrides },
        programmed.factory,
        (failure: unknown): void =>
        {
            maintenanceFailures.push(failure);
        },
        { monotonicNowMs: clock.now, reaperIntervalMs: 5 }
    );

    return { pool, maintenanceFailures };
}

/** Waits out at least a few 5ms reaper intervals. */
async function waitForReaperTicks(): Promise<void>
{
    await Bun.sleep(30);
}

describe("ConnectionPool — maintenance", () => {
    describe("the lazy minimum", () => {
        test("min is NOT satisfied before first use; after first use the reaper backfills to min and holds it", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool({ min: 2, max: 5 }, programmed, clock);

            await waitForReaperTicks();
            expect(programmed.creationCount).toBe(0);

            const firstConnection = await pool.acquire();
            await pool.release(firstConnection);
            await waitForReaperTicks();

            expect(pool.stats()).toMatchObject({ size: 2, idle: 2, createdTotal: 2 });
        });
    });

    describe("checkout validation pings", () => {
        test("a warm checkout never pings — the work that just ran on the connection already proved it alive", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool({ validatePingAfterIdleSeconds: 60 }, programmed, clock);

            const connection = await pool.acquire();
            await pool.release(connection);
            const reacquired = await pool.acquire();

            expect(reacquired).toBe(connection);
            expect(programmed.builtConnections[0].pingCount).toBe(0);
        });

        test("a long-idle checkout pays for exactly one ping and is handed out when it survives", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool({ validatePingAfterIdleSeconds: 60 }, programmed, clock);

            const connection = await pool.acquire();
            await pool.release(connection);
            clock.advanceSeconds(61);

            const reacquired = await pool.acquire();

            expect(reacquired).toBe(connection);
            expect(programmed.builtConnections[0].pingCount).toBe(1);
        });

        test("a failed ping destroys the candidate, reports the failure, and the walk continues to the next idle", async () => {
            const clock = fakeClock();
            const halfOpenFailure = new Error("the socket is half-open");
            const programmed = new ProgrammedConnectionFactory();
            const { pool, maintenanceFailures } = buildMaintainedPool(
                { max: 2, validatePingAfterIdleSeconds: 60 },
                programmed,
                clock
            );

            const olderConnection = await pool.acquire();
            const newerConnection = await pool.acquire();
            await pool.release(olderConnection);
            await pool.release(newerConnection);

            // The LIFO head is the newer connection — script ITS ping
            // to fail so the walk has somewhere to continue to.
            programmed.builtConnections[1].scriptPingFailure(halfOpenFailure);
            clock.advanceSeconds(61);

            const survivor = await pool.acquire();

            expect(survivor).toBe(olderConnection);
            expect(maintenanceFailures).toEqual([halfOpenFailure]);
            expect(programmed.builtConnections[1].closeCount).toBe(1);
            expect(programmed.builtConnections[0].pingCount).toBe(1);
            expect(pool.stats()).toMatchObject({ evictedTotal: 1, createdTotal: 2 });
        });
    });

    describe("checkout healing", () => {
        test("a dead idle at the hand-out end is destroyed and the walk serves the healthy one behind it", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool({ max: 2 }, programmed, clock);

            const olderConnection = await pool.acquire();
            const newerConnection = await pool.acquire();
            await pool.release(olderConnection);
            await pool.release(newerConnection);

            programmed.builtConnections[1].simulateDeath();

            const survivor = await pool.acquire();

            expect(survivor).toBe(olderConnection);
            expect(programmed.builtConnections[1].closeCount).toBe(1);
            expect(pool.stats()).toMatchObject({ evictedTotal: 1, createdTotal: 2 });
        });

        test("when every idle is lifetime-expired the walk destroys them all and creates fresh for the caller", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool({ max: 3, maxLifetimeSeconds: 300 }, programmed, clock);

            const firstConnection = await pool.acquire();
            const secondConnection = await pool.acquire();
            await pool.release(firstConnection);
            await pool.release(secondConnection);

            clock.advanceSeconds(301);
            const freshConnection = await pool.acquire();

            expect(freshConnection).not.toBe(firstConnection);
            expect(freshConnection).not.toBe(secondConnection);
            expect(pool.stats()).toMatchObject({ evictedTotal: 2, createdTotal: 3, size: 1 });
        });
    });

    describe("the reaper sweep", () => {
        test("idle-timeout retirement stops at min and takes the OLDEST-released first — the warm floor never churns", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool(
                { min: 1, max: 3, idleTimeoutSeconds: 10, validatePingAfterIdleSeconds: 3_600 },
                programmed,
                clock
            );

            const firstConnection = await pool.acquire();
            const secondConnection = await pool.acquire();
            const thirdConnection = await pool.acquire();

            await pool.release(firstConnection);
            clock.advanceSeconds(1);
            await pool.release(secondConnection);
            clock.advanceSeconds(1);
            await pool.release(thirdConnection);

            clock.advanceSeconds(11);
            await waitForReaperTicks();

            expect(pool.stats()).toMatchObject({ size: 1, idle: 1, evictedTotal: 2 });
            // Oldest-released retire first; the most recently released
            // connection is the surviving warm floor.
            expect(firstConnection.state).toBe(PooledConnectionState.Closed);
            expect(secondConnection.state).toBe(PooledConnectionState.Closed);
            expect(thirdConnection.state).toBe(PooledConnectionState.Idle);
        });

        test("dead idles retire unconditionally — min is restored by backfill, not by keeping corpses", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool({ min: 2, max: 3 }, programmed, clock);

            const firstConnection = await pool.acquire();
            const secondConnection = await pool.acquire();
            await pool.release(firstConnection);
            await pool.release(secondConnection);

            programmed.builtConnections[0].simulateDeath();
            programmed.builtConnections[1].simulateDeath();
            await waitForReaperTicks();

            expect(pool.stats()).toMatchObject({ size: 2, idle: 2, evictedTotal: 2, createdTotal: 4 });
            expect(programmed.builtConnections[0].closeCount).toBe(1);
            expect(programmed.builtConnections[1].closeCount).toBe(1);
        });

        test("lifetime-expired idles retire unconditionally too, then backfill restores min", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool(
                { min: 2, max: 3, maxLifetimeSeconds: 300, idleTimeoutSeconds: 3_600 },
                programmed,
                clock
            );

            const firstConnection = await pool.acquire();
            const secondConnection = await pool.acquire();
            await pool.release(firstConnection);
            await pool.release(secondConnection);

            clock.advanceSeconds(301);
            await waitForReaperTicks();

            expect(pool.stats()).toMatchObject({ size: 2, evictedTotal: 2, createdTotal: 4 });
        });

        test("a backfill creation failure is reported, ends that sweep, and the next tick retries", async () => {
            const clock = fakeClock();
            const backfillFailure = new Error("backfill refused");
            const programmed = new ProgrammedConnectionFactory();
            const { pool, maintenanceFailures } = buildMaintainedPool({ min: 2, max: 3 }, programmed, clock);

            const firstConnection = await pool.acquire();
            await pool.release(firstConnection);
            programmed.queueCreationFailure(backfillFailure);

            await waitForReaperTicks();

            expect(maintenanceFailures).toContain(backfillFailure);
            // A later tick retried past the one-shot failure and
            // completed the backfill.
            expect(pool.stats()).toMatchObject({ size: 2, createdTotal: 2 });
        });

        test("sweeps serialise: a slow backfill creation blocks further sweeps instead of over-backfilling", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool({ min: 2, max: 5 }, programmed, clock);

            const firstConnection = await pool.acquire();
            await pool.release(firstConnection);
            programmed.deferCreations();

            // Many ticks pass while creation #2 hangs — exactly one
            // backfill creation may be in flight.
            await waitForReaperTicks();
            expect(programmed.creationCount).toBe(2);

            programmed.pendingCreations[0].settleWithNewConnection();
            await waitForReaperTicks();

            expect(programmed.creationCount).toBe(2);
            expect(pool.stats()).toMatchObject({ size: 2, idle: 2 });
        });

        test("no sweeps run after a drain — the reaper is stopped and stays stopped", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool, maintenanceFailures } = buildMaintainedPool({ min: 2, max: 3 }, programmed, clock);

            const firstConnection = await pool.acquire();
            await pool.release(firstConnection);
            await pool.drain(0);

            const creationCountAtDrain = programmed.creationCount;
            await waitForReaperTicks();

            expect(programmed.creationCount).toBe(creationCountAtDrain);
            expect(maintenanceFailures).toEqual([]);
        });
    });

    describe("failure ownership", () => {
        test("a first-acquire creation failure belongs to the caller; the backfill's own failures go to the maintenance callback", async () => {
            const clock = fakeClock();
            const callerFailure = new Error("creation refused for the caller");
            const backfillFailure = new Error("creation refused for the backfill");
            const programmed = new ProgrammedConnectionFactory()
                .queueCreationFailure(callerFailure)
                .queueCreationFailure(backfillFailure);
            const { pool, maintenanceFailures } = buildMaintainedPool({ min: 1, max: 2 }, programmed, clock);

            let observedRejection: unknown = null;

            try
            {
                await pool.acquire();
            }
            catch (thrown)
            {
                observedRejection = thrown;
            }

            expect(observedRejection).toBe(callerFailure);

            // First use has been served (even though it failed), so
            // the reaper is running: its backfill eats the second
            // failure, reports it, and a later tick succeeds.
            await waitForReaperTicks();

            expect(maintenanceFailures).toContain(backfillFailure);
            expect(maintenanceFailures).not.toContain(callerFailure);
            expect(pool.stats()).toMatchObject({ size: 1, idle: 1 });
        });

        test("a close failure during eviction is reported and the eviction still completes — teardown never wedges a checkout", async () => {
            const clock = fakeClock();
            const closeFailure = new Error("teardown refused");
            const programmed = new ProgrammedConnectionFactory();
            const { pool, maintenanceFailures } = buildMaintainedPool({ max: 2 }, programmed, clock);

            const connection = await pool.acquire();
            await pool.release(connection);

            programmed.builtConnections[0].simulateDeath();
            programmed.builtConnections[0].scriptCloseFailure(closeFailure);

            const freshConnection = await pool.acquire();

            expect(freshConnection).not.toBe(connection);
            expect(maintenanceFailures).toEqual([closeFailure]);
            expect(pool.stats()).toMatchObject({ evictedTotal: 1, createdTotal: 2 });
        });
    });

    describe("counter semantics", () => {
        test("acquiredTotal counts hand-outs including reuse; createdTotal counts sockets; evictedTotal counts policy destructions only", async () => {
            const clock = fakeClock();
            const programmed = new ProgrammedConnectionFactory();
            const { pool } = buildMaintainedPool({ max: 2 }, programmed, clock);

            const connection = await pool.acquire();
            await pool.release(connection);
            const reacquired = await pool.acquire();
            await pool.release(reacquired);

            expect(pool.stats()).toEqual({
                size: 1,
                idle: 1,
                inUse: 0,
                waiting: 0,
                acquiredTotal: 2,
                createdTotal: 1,
                evictedTotal: 0,
            });
        });
    });
});
