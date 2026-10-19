/**
 * Why the unit of work found an object stale:
 *
 * - `update-affected-no-row`: an UPDATE a commit planned affected no
 *   row. The row was deleted after the request loaded it, or, when the
 *   version was checked, saved by someone since.
 * - `expected-version-mismatch`: `expectVersion()` found the object at
 *   another version than the one its caller saw.
 */
export type StaleEntityReason = "update-affected-no-row" | "expected-version-mismatch";
