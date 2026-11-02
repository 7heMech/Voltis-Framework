/**
 * A table repository's upsert, named as the caller wrote it: what an
 * `UpsertRaceError` reports raced, and what an upsert's refusals name.
 */
export type UpsertOperation = "firstOrCreate()" | "updateOrCreate()";
