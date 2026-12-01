/**
 * What a request's one save did to the stored session:
 *
 * - `unchanged`: the request changed nothing that is stored. At most the
 *   session's last activity was written.
 * - `saved`: the request's changes were stored, on the session it loaded
 *   or as a new session.
 * - `ended`: the request invalidated the session it loaded, and stored
 *   nothing in its place.
 * - `superseded`: the write found the session's ID rotated, or the
 *   session revoked, by another request, so it wrote nothing. A
 *   deletion that applies only to the session as the request loaded
 *   it, and found it locked by another request, is reported this way
 *   too.
 */
export type SessionSaveOutcome = "unchanged" | "saved" | "ended" | "superseded";
