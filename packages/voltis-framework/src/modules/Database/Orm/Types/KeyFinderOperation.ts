/**
 * A repository finder that takes a key, named as the caller wrote it,
 * so a key argument it refuses is reported against the call that was
 * given it.
 */
export type KeyFinderOperation = "find()" | "findOrFail()" | "findMany()";
