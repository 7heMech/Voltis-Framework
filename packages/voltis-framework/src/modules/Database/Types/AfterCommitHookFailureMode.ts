/**
 * What `transaction()` does when an `afterCommit` hook fails. The
 * COMMIT itself has already stood by the time any hook runs, so this
 * is a policy about surfacing, never about atomicity — the setting is
 * `database.transactions.afterCommitHookFailure`, overridable per
 * call through the transaction options.
 *
 *   Log   — each failing hook is logged at error level and the
 *           remaining hooks still run; `transaction()` resolves
 *           normally. The default.
 *   Throw — stop at the first failing hook and surface it as
 *           `AfterCommitHookError`, with the hook's failure attached
 *           as `cause`.
 */
export const AfterCommitHookFailureMode = {
    Log: "log",
    Throw: "throw",
} as const;

export type AfterCommitHookFailureMode = typeof AfterCommitHookFailureMode[keyof typeof AfterCommitHookFailureMode];
