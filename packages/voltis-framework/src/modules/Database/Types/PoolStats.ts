/**
 * A live counter snapshot for ONE connection pool. Returned by
 * `db().stats()` and embedded verbatim in `ConnectionAcquireTimeoutError`
 * messages so an exhausted pool describes itself at the failure site.
 *
 * Gauge semantics: `size` counts the physical connections the pool
 * currently owns (`idle + inUse`); `waiting` counts callers queued in
 * the FIFO acquire queue right now.
 *
 * Counter semantics (monotonic over the pool's lifetime):
 * `acquiredTotal` — successful acquires handed to callers;
 * `createdTotal` — physical connections opened; `evictedTotal` —
 * connections destroyed by pool policy (death, failed validation ping,
 * idle/lifetime retirement). Drain-time closes are shutdown, not
 * eviction, and do not increment `evictedTotal`.
 */
export type PoolStats = {
    readonly size: number;
    readonly idle: number;
    readonly inUse: number;
    readonly waiting: number;
    readonly acquiredTotal: number;
    readonly createdTotal: number;
    readonly evictedTotal: number;
};

/**
 * The per-connection aggregate `DatabaseConnection.stats()` returns:
 * one snapshot per pool side. An entry with no read/write split owns
 * exactly one pool — reported as `write`, with `read: null`.
 */
export type ConnectionPoolStats = {
    readonly write: PoolStats;
    readonly read: PoolStats | null;
};
