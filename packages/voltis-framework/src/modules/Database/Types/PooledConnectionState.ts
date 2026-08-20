/**
 * Lifecycle of one pooled physical connection.
 *
 *   Idle     — parked in the pool, ready to hand out.
 *   InUse    — checked out by a caller.
 *   Retiring — being closed deliberately (reaper sweep, drain, or
 *              eviction of an expired/failed connection).
 *   Dead     — the driver announced death; permanently unusable and
 *              awaiting teardown at the next pool boundary.
 *   Closed   — torn down; terminal.
 *
 * The CREATING stage has no wrapper state deliberately: while a
 * physical connection is still being opened there is nothing to wrap,
 * so the pool counts pending creations separately and a
 * `PooledConnection` exists only once its socket does.
 */
export const PooledConnectionState = {
    Idle: "idle",
    InUse: "in-use",
    Retiring: "retiring",
    Dead: "dead",
    Closed: "closed",
} as const;

export type PooledConnectionState = typeof PooledConnectionState[keyof typeof PooledConnectionState];
