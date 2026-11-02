/**
 * Why the unit of work refused an object it cannot place:
 *
 * - `not-request-owned`: the object is plain — no repository handed it
 *   out in a request: a literal, a copy, a row read with the query
 *   builder or outside any request scope, an entity built outside any
 *   request, or a domain object that does not extend `Entity`. The unit
 *   of work tracks only objects that belong to their request.
 * - `value-of-another-object`: the object is a value read off an object
 *   the ORM handed out — a jsonb document or a list cell of a row, a
 *   collection an entity holds — which belongs to that object and is
 *   written with it, never as a row or an entity of its own.
 * - `carries-generated-key`: the object belongs to this request and is
 *   untracked, but already holds a database-generated key.
 * - `other-table`: the object belongs to another table than the one
 *   asked for: this request loaded, staged or committed it through a
 *   repository of that table, a commit of this request deleted its row
 *   there, or `make()` made it for that table.
 * - `tracked-elsewhere`: this request holds the object for the table
 *   asked for, but as another mapping of it: as a row where an
 *   aggregate repository's root is asked for, as a root where a row
 *   is, or as another aggregate repository's root — loaded, staged or
 *   deleted through that mapping's repository, or made by `make()` as
 *   a row.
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
 *   staged again where its row was, on a table whose key the database
 *   generates — a key that cannot be inserted again — or given there to
 *   a call that reads what the unit of work recorded for it. On a table
 *   whose key the application assigns, such an object is new again:
 *   staging it inserts its row again. Given to a repository of another
 *   table, or of another mapping, it is refused as `other-table` or
 *   `tracked-elsewhere`.
 * - `row-written-twice`: a commit would write one stored row, a part's
 *   row included, through two objects — through each an UPDATE that
 *   saves, restores or retires it, a DELETE, or a write of a part the
 *   object owns — because the request holds two objects for the row,
 *   as when it is read again after `chunk()` released it or `clear()`
 *   dropped the identity map, or read through two repositories that
 *   each keep their own objects, such as a table repository and an
 *   aggregate repository. The object named is the one the commit
 *   planned second.
 */
export type UntrackedRowReason =
    | "not-request-owned"
    | "value-of-another-object"
    | "carries-generated-key"
    | "other-table"
    | "tracked-elsewhere"
    | "part-owned-elsewhere"
    | "primary-key-collision"
    | "not-tracked"
    | "deleted-by-commit"
    | "row-written-twice";
