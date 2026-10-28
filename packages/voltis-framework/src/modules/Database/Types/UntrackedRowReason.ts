/**
 * Why the unit of work refused an object it does not track as given:
 *
 * - `not-request-owned`: the object is plain — no repository handed it
 *   out in a request: a literal, a copy, a row read with the query
 *   builder or outside any request scope, an entity built outside any
 *   request, or a domain object that does not extend `Entity`. The unit
 *   of work tracks only objects that belong to their request.
 * - `carries-generated-key`: the object belongs to this request and is
 *   untracked, but already holds a database-generated key.
 * - `tracked-elsewhere`: this request tracks the object under another
 *   repository or table.
 * - `part-owned-elsewhere`: an aggregate holds, as one of its parts, an
 *   object that belongs elsewhere: a part loaded under another owner, or
 *   under another of its owner's parts, or one object held as a part
 *   twice in one commit.
 * - `primary-key-collision`: inserting the object collided with a stored
 *   row's primary key — a new object's INSERT, or an upsert's whose
 *   match is another unique key.
 * - `not-tracked`: a call that reads what the unit of work recorded for
 *   an object, such as its version, was given one this request holds no
 *   record of, such as a new object before the commit that inserts it,
 *   or one read outside any request scope.
 * - `deleted-by-commit`: a commit of this request deleted the object's
 *   row, so the unit of work no longer tracks it, and the object was
 *   staged again on a table whose key the database generates — a key
 *   that cannot be inserted again — or given to a call that reads what
 *   the unit of work recorded for it. On a table whose key the
 *   application assigns, such an object is new again: staging it inserts
 *   its row again.
 */
export type UntrackedRowReason =
    | "not-request-owned"
    | "carries-generated-key"
    | "tracked-elsewhere"
    | "part-owned-elsewhere"
    | "primary-key-collision"
    | "not-tracked"
    | "deleted-by-commit";
