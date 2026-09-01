/**
 * When a pool wipes session state (`DISCARD ALL`, plus re-applying a
 * configured `search_path`) before a released connection re-enters
 * circulation.
 *
 *   Auto   — reset only connections the framework observed being
 *            DIRTIED: a session-state statement (non-LOCAL `SET`,
 *            `CREATE TEMP …`, `PREPARE`, `LISTEN`, `DECLARE`), any
 *            `unsafeRaw` script, or a non-atomic `batch()`. Clean
 *            traffic — the overwhelming majority — pays nothing.
 *   Always — reset every release, one round trip each: guaranteed
 *            hygiene that also covers session effects the framework
 *            cannot see (state created inside SQL function calls,
 *            e.g. `select pg_advisory_lock(…)`).
 *   Off    — never reset; session state survives release, and reusing
 *            it across borrowers is the application's own contract.
 */
export const SessionResetMode = {
    Auto: "auto",
    Always: "always",
    Off: "off",
} as const;

export type SessionResetMode = typeof SessionResetMode[keyof typeof SessionResetMode];
