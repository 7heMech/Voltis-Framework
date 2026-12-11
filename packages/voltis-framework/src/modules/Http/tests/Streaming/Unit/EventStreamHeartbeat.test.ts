import { describe, expect, test } from "bun:test";
import { EventStreamHeartbeat } from "#voltis/modules/Http/Streaming/EventStreamHeartbeat";

/**
 * The heartbeat scheduler in isolation. The stream engine drives each
 * member exactly once per stream, so the guards below — the double-arm
 * guard, `stop()` idempotence, the disabled-interval no-op — are
 * unreachable through engine-level tests and are pinned here directly.
 *
 * Real timers with generous windows: the assertions are about whether
 * ticking happens at all (and stops staying stopped), never about
 * precise tick counts.
 */

async function sleepMs(milliseconds: number): Promise<void>
{
    await new Promise<void>((resolve) =>
    {
        setTimeout(resolve, milliseconds);
    });
}

describe("EventStreamHeartbeat", () => {
    describe("start()", () => {
        test("ticks the frame writer repeatedly once started", async () => {
            let tickCount = 0;
            const heartbeat = new EventStreamHeartbeat(5, () => { tickCount += 1; });

            heartbeat.start();
            await sleepMs(40);
            heartbeat.stop();

            expect(tickCount).toBeGreaterThanOrEqual(2);
        });

        test("a second start() while armed is a no-op — one stop() fully disarms, so no orphan interval can outlive the stream", async () => {
            // The hazard the guard exists for: a double-armed second
            // interval would survive the single stop() every terminal
            // stream transition performs, pinning the event loop forever.
            let tickCount = 0;
            const heartbeat = new EventStreamHeartbeat(5, () => { tickCount += 1; });

            heartbeat.start();
            heartbeat.start();
            expect(heartbeat.isRunning).toBe(true);

            heartbeat.stop();
            expect(heartbeat.isRunning).toBe(false);

            const tickCountWhenStopped = tickCount;
            await sleepMs(30);

            // A leaked second interval would keep incrementing past the
            // stop — the frozen count is the pin.
            expect(tickCount).toBe(tickCountWhenStopped);
        });

        test("a non-positive interval disables heartbeats — start() is a no-op, isRunning stays false, and nothing ever ticks", async () => {
            let zeroIntervalTicks = 0;
            let negativeIntervalTicks = 0;
            const zeroHeartbeat = new EventStreamHeartbeat(0, () => { zeroIntervalTicks += 1; });
            const negativeHeartbeat = new EventStreamHeartbeat(-100, () => { negativeIntervalTicks += 1; });

            zeroHeartbeat.start();
            negativeHeartbeat.start();

            expect(zeroHeartbeat.isRunning).toBe(false);
            expect(negativeHeartbeat.isRunning).toBe(false);

            await sleepMs(25);

            expect(zeroIntervalTicks).toBe(0);
            expect(negativeIntervalTicks).toBe(0);
        });
    });

    describe("stop()", () => {
        test("is idempotent — a second stop() on a disarmed heartbeat neither throws nor resurrects the timer", () => {
            const heartbeat = new EventStreamHeartbeat(5, () => {});

            heartbeat.start();
            heartbeat.stop();

            expect(() => heartbeat.stop()).not.toThrow();
            expect(heartbeat.isRunning).toBe(false);
        });

        test("stop() before any start() is a safe no-op", () => {
            const heartbeat = new EventStreamHeartbeat(5, () => {});

            expect(() => heartbeat.stop()).not.toThrow();
            expect(heartbeat.isRunning).toBe(false);
        });
    });

    describe("isRunning", () => {
        test("tracks the full lifecycle — false before start, true while armed, false after stop, and armable again afterwards", () => {
            const heartbeat = new EventStreamHeartbeat(1_000, () => {});

            expect(heartbeat.isRunning).toBe(false);

            heartbeat.start();
            expect(heartbeat.isRunning).toBe(true);

            heartbeat.stop();
            expect(heartbeat.isRunning).toBe(false);

            heartbeat.start();
            expect(heartbeat.isRunning).toBe(true);

            heartbeat.stop();
        });
    });
});
