/**
 * What the shutdown drain fan-out actually did — recorded by
 * `DatabaseManager.shutdown()` once every instantiated pool has been
 * drained, and read back by presentation surfaces (the serve command's
 * shutdown narrative) that show the database's teardown as a
 * first-class step rather than a log-only detail.
 *
 * Counts are totals across every drained pool, never per-pool figures —
 * the per-connection detail stays on the `Database` log channel.
 */
export type DatabaseShutdownReport = {
    /**
     * How many pools existed to drain. Zero means the database was
     * configured but no connection was ever used, so there was nothing
     * to tear down.
     */
    readonly drainedPoolCount: number;
    /**
     * In-use connections force-closed after the in-use grace window
     * expired, totalled across every pool.
     */
    readonly forceClosedCount: number;
    /**
     * Callers still waiting on an acquire when the drain rejected
     * them, totalled across every pool.
     */
    readonly rejectedWaiterCount: number;
    /** Duration of the whole drain fan-out, measured monotonically. */
    readonly durationMs: number;
};
