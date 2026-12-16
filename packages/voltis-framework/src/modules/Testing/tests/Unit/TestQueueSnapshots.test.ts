import { afterEach, describe, expect, test } from "bun:test";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import { WorkerSlotState } from "#voltis/modules/Queue/Enums/WorkerSlotState";
import { InstanceHeartbeat } from "#voltis/modules/Server/Instance/InstanceHeartbeat";
import { TestQueueSnapshots } from "#voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";

/**
 * The status snapshots the queue's stop, start and status suites read.
 * Their heartbeat is judged on the framework clock, so a snapshot whose
 * heartbeat came from another clock would read stale under a frozen clock,
 * and a stopper case would refuse to force-kill for the wrong reason.
 */
afterEach(() =>
{
    Clock.bind(new SystemClock());
});

describe("TestQueueSnapshots", () =>
{
    test("of() is supervisor 4424242 with one running worker, started a minute before a heartbeat that is now on a frozen clock", () =>
    {
        Clock.bind(new FrozenClock(Instant.fromIso("2026-11-12T10:00:00.000Z")));

        const snapshot = TestQueueSnapshots.of();

        expect(snapshot.pid).toBe(TestQueueSnapshots.SUPERVISOR_PID);
        expect([snapshot.startedAt, snapshot.heartbeatAt]).toEqual(["2026-11-12T09:59:00.000Z", "2026-11-12T10:00:00.000Z"]);
        expect(InstanceHeartbeat.ageMsOf(snapshot.heartbeatAt)).toBe(0);
        expect(snapshot.workers).toEqual([{
            slot: 1,
            pid: TestQueueSnapshots.FIRST_WORKER_PID,
            state: WorkerSlotState.Running,
            restarts: 0,
            restartsAt: null,
            lastExit: null,
        }]);
    });

    test("a heartbeat age moves the heartbeat back by that much, and overrides replace whole fields", () =>
    {
        Clock.bind(new FrozenClock(Instant.fromIso("2026-11-12T10:00:00.000Z")));

        const snapshot = TestQueueSnapshots.of({ stopBudgetMs: 5, workers: [] }, 45_000);

        expect(InstanceHeartbeat.ageMsOf(snapshot.heartbeatAt)).toBe(45_000);
        expect([snapshot.stopBudgetMs, snapshot.workers]).toEqual([5, []]);
    });

    test("the default pids are above the largest pid Linux or macOS gives a process, so no real process answers to them", () =>
    {
        expect(TestQueueSnapshots.SUPERVISOR_PID).toBeGreaterThan(4_194_304);
        expect(TestQueueSnapshots.FIRST_WORKER_PID).toBeGreaterThan(4_194_304);
    });

    test("worker() numbers its pid by slot, and takes what a test names over it", () =>
    {
        expect(TestQueueSnapshots.worker(3).pid).toBe(TestQueueSnapshots.FIRST_WORKER_PID + 2);
        expect(TestQueueSnapshots.worker(2, { pid: null, state: WorkerSlotState.Failing })).toMatchObject({
            slot: 2,
            pid: null,
            state: WorkerSlotState.Failing,
        });
    });
});
