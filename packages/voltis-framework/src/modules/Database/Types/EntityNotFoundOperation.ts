/**
 * The repository call an `EntityNotFoundError` reports, named as the
 * caller wrote it: a key finder's `findOrFail()`, or a repository
 * query's `firstOrFail()`. The error's advice names the call's own
 * verbs.
 */
export type EntityNotFoundOperation = "findOrFail()" | "firstOrFail()";
