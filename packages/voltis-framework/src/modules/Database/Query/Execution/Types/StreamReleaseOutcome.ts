/** Why a stream's connection is being released — what the lease and the close log read. */
export const StreamReleaseOutcome = {
    /** The cursor answered its empty batch. */
    Exhausted: "exhausted",

    /** The consumer stopped early: `break`, `return`, a `throw` in the loop body, or an explicit `close()`. */
    Returned: "returned",

    /** A read failed; the lease judges the connection's health before deciding its fate. */
    Failed: "failed",

    /** The idle watchdog closed a stream nobody pulled within its window. */
    IdleTimedOut: "idle-timed-out",
} as const;

export type StreamReleaseOutcome = typeof StreamReleaseOutcome[keyof typeof StreamReleaseOutcome];
