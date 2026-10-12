/**
 * Why the unit of work could not serve a call: `no-scope` when the code
 * runs outside any request scope, `scope-ended` when the request scope
 * it belongs to has already ended.
 */
export type UnitOfWorkUnavailableReason = "no-scope" | "scope-ended";
