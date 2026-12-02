/**
 * What checking an open stream's session as the stream is registered
 * came to:
 *
 * - `stored`: the store holds the session, live, for the stream's user.
 * - `not-stored`: it does not: the session expired, was deleted, or
 *   belongs to another user now.
 * - `unreadable`: the store could not be read. `readFailure` is what
 *   the read threw.
 */
export type StreamSessionCheck =
    | { readonly outcome: "stored" }
    | { readonly outcome: "not-stored" }
    | { readonly outcome: "unreadable"; readonly readFailure: unknown };
