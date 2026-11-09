/**
 * Where one of the supervisor's worker slots stands:
 *
 * - `Starting`: its worker has been started and has not yet reported that
 *   it is taking jobs.
 * - `Running`: its worker is taking jobs.
 * - `Failing`: its last worker exited without a planned recycle, and the
 *   next one starts once the restart backoff has passed.
 * - `Stopping`: the supervisor is stopping, and its worker has been asked
 *   to stop.
 * - `Stopped`: the supervisor is stopping, and its worker has exited.
 */
export const WorkerSlotState = {
    Starting: "starting",
    Running: "running",
    Failing: "failing",
    Stopping: "stopping",
    Stopped: "stopped",
} as const;

export type WorkerSlotState = typeof WorkerSlotState[keyof typeof WorkerSlotState];
