/** A timer the schedule runner armed, which it can cancel. */
export type ScheduleTimer = {
    /** Stops the timer, so its callback is never called. Idempotent. */
    readonly cancel: () => void;
};

/**
 * Arms a timer that calls `onDue` once `delayMs` has passed. The schedule
 * runner's one way to wait, so a test can drive its fires without a wall
 * clock. The timer it arms must never hold the process open.
 */
export type ScheduleTimerStarter = (delayMs: number, onDue: () => void) => ScheduleTimer;
