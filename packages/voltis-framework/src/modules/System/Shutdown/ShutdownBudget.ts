/**
 * The live remaining allowance of one shutdown run's overall watchdog
 * window (`app.shutdown.timeoutMs`), handed to module `shutdown()`
 * hooks. A hook that waits — the database drain's in-use grace is the
 * shipped case — sizes its wait against what is actually LEFT when its
 * turn comes, not against a configured value that earlier steps (the
 * HTTP drain, other hooks) may already have spent, so no hook can be
 * the step that blows the watchdog's ceiling.
 *
 * `remainingMs()` is a live read, floored at zero — call it at the
 * moment the wait is sized, not once up front.
 */
export type ShutdownBudget = {
    readonly remainingMs: () => number;
};
