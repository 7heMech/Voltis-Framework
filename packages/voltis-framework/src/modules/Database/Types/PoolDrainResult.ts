/**
 * What `ConnectionPool.drain()` reports back to the shutdown path.
 * Both counts exist so the caller can log an honest shutdown line:
 * waiters turned away with `PoolClosedError`, and in-use connections
 * force-closed because their callers did not release them within the
 * drain's grace window. A clean drain reports zeros.
 */
export type PoolDrainResult = {
    readonly rejectedWaiterCount: number;
    readonly forceClosedCount: number;
};
