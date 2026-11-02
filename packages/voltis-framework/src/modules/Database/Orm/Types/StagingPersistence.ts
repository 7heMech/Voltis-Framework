/**
 * Whether an object being staged is `new` to the unit of work, or
 * `tracked`: loaded or inserted by this request scope.
 */
export type StagingPersistence = "new" | "tracked";
