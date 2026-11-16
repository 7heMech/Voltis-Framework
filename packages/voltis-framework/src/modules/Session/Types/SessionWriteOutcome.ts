/**
 * What became of a write fenced on the ID a request loaded its session by:
 *
 * - `applied`: the row still held that ID, and the write stands.
 * - `superseded`: the row no longer holds it, because the ID was rotated
 *   or the session was revoked while the request ran. Nothing was written.
 */
export type SessionWriteOutcome =
    | { readonly outcome: "applied" }
    | { readonly outcome: "superseded" };
