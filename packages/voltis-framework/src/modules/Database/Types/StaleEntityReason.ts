/**
 * Why the unit of work found an object stale:
 *
 * - `update-affected-no-row`: the UPDATE a commit planned to save or
 *   restore an object affected no row. The row was deleted after the
 *   request loaded it, or, when the version was checked, saved by
 *   someone since. A removal's retirement that finds no live row is no
 *   failure, and never reports this.
 * - `expected-version-mismatch`: `expectVersion()` found the object at
 *   another version than the one its caller saw.
 */
export type StaleEntityReason = "update-affected-no-row" | "expected-version-mismatch";
