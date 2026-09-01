/**
 * The isolation level a transaction runs under (`BEGIN ISOLATION
 * LEVEL …`) — the honest Postgres set.
 *
 *   ReadCommitted  — every statement sees the latest committed
 *                    snapshot. The server default; an optionless
 *                    transaction runs a bare `BEGIN` and inherits it.
 *   RepeatableRead — one snapshot for the whole transaction; a
 *                    concurrent-update conflict fails with
 *                    `SerializationFailureError` (SQLSTATE 40001).
 *   Serializable   — true serialisability via SSI: anomalies that
 *                    would break a serial order surface as
 *                    `SerializationFailureError`, the class the
 *                    `retries` transaction option re-runs
 *                    automatically.
 *
 * `READ UNCOMMITTED` is deliberately absent: Postgres accepts the
 * phrase but silently executes READ COMMITTED, and an option that
 * lies about its semantics fails the module's honesty bar.
 */
export const IsolationLevel = {
    ReadCommitted: "read committed",
    RepeatableRead: "repeatable read",
    Serializable: "serializable",
} as const;

export type IsolationLevel = typeof IsolationLevel[keyof typeof IsolationLevel];
