import { describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { PooledConnection } from "@voltis/modules/Database/Pool/PooledConnection";
import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";

function deathStub(): ConnectionLostError
{
    return new ConnectionLostError("fake target", "killed for the test");
}

describe("PooledConnection", () => {
    describe("initial state", () => {
        test("a fresh wrapper is Idle with zero uses and no death on record", () => {
            const pooled = new PooledConnection(new FakeDriverConnection(), 1_000);

            expect(pooled.state).toBe(PooledConnectionState.Idle);
            expect(pooled.useCount).toBe(0);
            expect(pooled.deathError).toBe(null);
            expect(pooled.createdAtMonotonicMs).toBe(1_000);
        });
    });

    describe("hand-out bookkeeping", () => {
        test("markInUse moves to InUse and counts every hand-out", () => {
            const pooled = new PooledConnection(new FakeDriverConnection(), 0);

            pooled.markInUse();
            expect(pooled.state).toBe(PooledConnectionState.InUse);
            expect(pooled.useCount).toBe(1);

            pooled.markIdle(50);
            pooled.markInUse();
            expect(pooled.useCount).toBe(2);
        });
    });

    describe("monotonic clocks — milliseconds in, seconds out", () => {
        test("idleSeconds counts from creation while the connection has never been handed out", () => {
            const pooled = new PooledConnection(new FakeDriverConnection(), 1_000);

            expect(pooled.idleSeconds(4_000)).toBe(3);
        });

        test("after a release, idleSeconds counts from the markIdle stamp — fractions preserved", () => {
            const pooled = new PooledConnection(new FakeDriverConnection(), 1_000);

            pooled.markInUse();
            pooled.markIdle(5_000);

            expect(pooled.idleSeconds(6_500)).toBe(1.5);
        });

        test("ageSeconds is anchored to creation and never moves with idle stamps", () => {
            const pooled = new PooledConnection(new FakeDriverConnection(), 1_000);

            pooled.markInUse();
            pooled.markIdle(5_000);

            expect(pooled.ageSeconds(6_500)).toBe(5.5);
        });

        test("fractional monotonic readings divide cleanly — performance.now() is not integral", () => {
            const pooled = new PooledConnection(new FakeDriverConnection(), 0.25);

            expect(pooled.idleSeconds(750.25)).toBe(0.75);
            expect(pooled.ageSeconds(1_500.25)).toBe(1.5);
        });
    });

    describe("death subscription", () => {
        test("the constructor subscribes: a driver death marks the wrapper Dead and records the error", () => {
            const fakeConnection = new FakeDriverConnection();
            const pooled = new PooledConnection(fakeConnection, 0);
            const announcedDeath = deathStub();

            fakeConnection.simulateDeath(announcedDeath);

            expect(pooled.state).toBe(PooledConnectionState.Dead);
            expect(pooled.deathError).toBe(announcedDeath);
        });

        test("wrapping an already-dead driver connection is Dead immediately — the late-listener rule flows through the constructor", () => {
            const fakeConnection = new FakeDriverConnection();
            const announcedDeath = deathStub();
            fakeConnection.simulateDeath(announcedDeath);

            const pooled = new PooledConnection(fakeConnection, 0);

            expect(pooled.state).toBe(PooledConnectionState.Dead);
            expect(pooled.deathError).toBe(announcedDeath);
        });

        test("a death arriving while InUse still marks Dead — the state every pool boundary reads", () => {
            const fakeConnection = new FakeDriverConnection();
            const pooled = new PooledConnection(fakeConnection, 0);

            pooled.markInUse();
            fakeConnection.simulateDeath();

            expect(pooled.state).toBe(PooledConnectionState.Dead);
        });

        test("only the driver's own announcement says the session is gone — a dead mark the framework sets to force an eviction does not", () => {
            // A transaction reads the difference to decide whether a
            // COMMIT can still reach the server: an evicted socket may
            // still work, a socket the driver declared dead cannot.
            const announcedConnection = new FakeDriverConnection();
            const announced = new PooledConnection(announcedConnection, 0);
            const evicted = new PooledConnection(new FakeDriverConnection(), 0);

            announcedConnection.simulateDeath(deathStub());
            evicted.markDead(deathStub());

            expect(announced.hasDriverAnnouncedDeath).toBe(true);
            expect(evicted.state).toBe(PooledConnectionState.Dead);
            expect(evicted.hasDriverAnnouncedDeath).toBe(false);
        });

        test("a death announcement racing a deliberate close is ignored — the Closed record wins", () => {
            // The socket's end event can arrive after the pool has
            // already torn the connection down on purpose; recording
            // Dead over Closed would misreport a routine teardown as
            // a failure.
            const fakeConnection = new FakeDriverConnection();
            const pooled = new PooledConnection(fakeConnection, 0);

            pooled.markRetiring();
            pooled.markClosed();
            fakeConnection.simulateDeath(deathStub());

            expect(pooled.state).toBe(PooledConnectionState.Closed);
            expect(pooled.deathError).toBe(null);
        });
    });

    describe("teardown transitions", () => {
        test("markRetiring and markClosed record the deliberate teardown stages", () => {
            const pooled = new PooledConnection(new FakeDriverConnection(), 0);

            pooled.markRetiring();
            expect(pooled.state).toBe(PooledConnectionState.Retiring);

            pooled.markClosed();
            expect(pooled.state).toBe(PooledConnectionState.Closed);
        });
    });
});
