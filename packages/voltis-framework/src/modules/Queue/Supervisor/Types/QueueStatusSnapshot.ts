import type { WorkerSlotState } from "#voltis/modules/Queue/Enums/WorkerSlotState";
import type { QueueStartOptions } from "#voltis/modules/Queue/Supervisor/Types/QueueStartOptions";

/** How one worker process ended. */
export type WorkerExitRecord = {
    /** Its exit code, or `null` when a signal ended it. */
    readonly code: number | null;

    /** The signal that ended it, such as `SIGKILL`, or `null` when it exited itself. */
    readonly signal: string | null;

    /** When it ended, ISO 8601 UTC. */
    readonly at: string;
};

/** One of the supervisor's worker slots, as `queue:status` shows it. */
export type WorkerSlotSnapshot = {
    /** The slot's number, from 1. */
    readonly slot: number;

    /** The pid of the slot's worker, or `null` while the slot has none running. */
    readonly pid: number | null;

    readonly state: WorkerSlotState;

    /** How many times a worker in this slot has been replaced, by a recycle or after a crash. */
    readonly restarts: number;

    /** When a failing slot's next worker starts, ISO 8601 UTC, or `null` when none is waiting to start. */
    readonly restartsAt: string | null;

    /** How the slot's last worker ended, or `null` when none has ended yet. */
    readonly lastExit: WorkerExitRecord | null;
};

/**
 * What a running supervisor publishes about itself and its workers, in
 * `storage/framework/queue.status.json`.
 */
export type QueueStatusSnapshot = {
    /** The supervisor's pid. */
    readonly pid: number;

    /** When the supervisor started, ISO 8601 UTC. */
    readonly startedAt: string;

    /** When this snapshot was written, ISO 8601 UTC: how readers judge whether it is stale. */
    readonly heartbeatAt: string;

    /** The entry file each worker is started from. */
    readonly entry: string;

    /**
     * How long the supervisor's own stop may take, in milliseconds: the
     * longest stop budget its workers reported, and the wait for a worker
     * it has to force-kill. `queue:stop` waits this long by default.
     */
    readonly stopBudgetMs: number;

    readonly startOptions: QueueStartOptions;

    /** One entry per slot, in slot order. */
    readonly workers: readonly WorkerSlotSnapshot[];
};
