/**
 * Why the unit of work refused to write an object it does not track
 * as staged:
 *
 * - `carries-generated-key`: the object is untracked but already holds
 *   a database-generated key — a row read with the query builder, or a
 *   copy of one.
 * - `tracked-elsewhere`: this request tracks the object under another
 *   repository or table.
 * - `part-owned-elsewhere`: an aggregate holds, as one of its parts, an
 *   object that belongs elsewhere: a part loaded under another owner, or
 *   under another of its owner's parts, or one object held as a part
 *   twice in one commit.
 * - `primary-key-collision`: inserting the object collided with a stored
 *   row's primary key.
 */
export type UntrackedRowReason =
    | "carries-generated-key"
    | "tracked-elsewhere"
    | "part-owned-elsewhere"
    | "primary-key-collision";
