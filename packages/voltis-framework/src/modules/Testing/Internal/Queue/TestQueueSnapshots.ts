import { Clock } from "@voltis/modules/DateTime/Clock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import type { QueueStatusSnapshot, WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";

/**
 * Queue supervisor status snapshots for the suites that read or write
 * `queue.status.json`: the status file, `queue:stop`'s and `queue:start`'s
 * engines, and `queue:status`. Each is a supervisor of pid
 * {@link SUPERVISOR_PID}, started a minute before its heartbeat, whose
 * heartbeat is now on the framework clock (a frozen clock included), so a
 * reader takes it as fresh, with one running worker in slot 1, and takes
 * whatever a test names over that. Times are written as the supervisor
 * writes them, to the millisecond.
 */
export class TestQueueSnapshots
{
    public static readonly displayName: string = "TestQueueSnapshots";

    /**
     * Above the largest pid Linux gives a process (`pid_max` is at most
     * 4,194,304) and macOS's (99,998), so a suite that signals for real
     * can never reach a process through a default snapshot.
     */
    public static readonly SUPERVISOR_PID: number = 4_424_242;
    public static readonly FIRST_WORKER_PID: number = 4_525_252;
    public static readonly STOP_BUDGET_MS: number = 1_000;

    /** What `queue:start` was asked for when nothing was named: one worker, every queue, no limits. */
    public static readonly START_OPTIONS: QueueStartOptions = {
        workers: 1,
        connection: null,
        queues: null,
        maxJobs: null,
        maxSeconds: null,
    };

    /** A snapshot, its heartbeat `heartbeatAgeMs` ago (0 when absent), with `overrides` over the defaults. */
    public static of(overrides: Partial<QueueStatusSnapshot> = {}, heartbeatAgeMs: number = 0): QueueStatusSnapshot
    {
        const heartbeatAtMs = Clock.now().toEpochMilliseconds() - heartbeatAgeMs;

        return {
            pid: TestQueueSnapshots.SUPERVISOR_PID,
            startedAt: TestQueueSnapshots.isoAt(heartbeatAtMs - 60_000),
            heartbeatAt: TestQueueSnapshots.isoAt(heartbeatAtMs),
            entry: "main.ts",
            stopBudgetMs: TestQueueSnapshots.STOP_BUDGET_MS,
            startOptions: TestQueueSnapshots.START_OPTIONS,
            workers: [TestQueueSnapshots.worker(1)],
            ...overrides,
        };
    }

    /**
     * Slot `slot`'s worker: running, with pid {@link FIRST_WORKER_PID}
     * plus the slot less one, never restarted, and `overrides` over that.
     */
    public static worker(slot: number, overrides: Partial<WorkerSlotSnapshot> = {}): WorkerSlotSnapshot
    {
        return {
            slot: slot,
            pid: TestQueueSnapshots.FIRST_WORKER_PID + slot - 1,
            state: WorkerSlotState.Running,
            restarts: 0,
            restartsAt: null,
            lastExit: null,
            ...overrides,
        };
    }

    /** `epochMilliseconds` as the supervisor writes a time: ISO 8601 UTC, to the millisecond. */
    public static isoAt(epochMilliseconds: number): string
    {
        return Instant.fromEpochMilliseconds(epochMilliseconds).toIso({ precision: IsoPrecision.Milliseconds });
    }
}
