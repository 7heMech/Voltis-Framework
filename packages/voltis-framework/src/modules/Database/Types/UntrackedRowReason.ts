/**
 * Why the unit of work refused to write an object it does not track
 * as staged:
 *
 * - `carries-generated-key`: the object is untracked but already holds
 *   a database-generated key — a row read with the query builder, or a
 *   copy of one.
 * - `tracked-elsewhere`: this request tracks the object under another
 *   repository or table.
 * - `primary-key-collision`: inserting the object collided with a stored
 *   row's primary key.
 */
export type UntrackedRowReason = "carries-generated-key" | "tracked-elsewhere" | "primary-key-collision";
