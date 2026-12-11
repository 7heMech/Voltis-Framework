import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";

/**
 * What a request's cookie led to when its session was started:
 *
 * - `loaded`: a stored session that has not expired.
 * - `none`: no session, for the reason named. The request then starts
 *   with an empty session, and nothing from the request is ever stored
 *   as a session's ID.
 */
export type SessionLoading =
    | { readonly outcome: "loaded"; readonly record: SessionRecord }
    | { readonly outcome: "none"; readonly reason: SessionAbsenceReason };

/**
 * Why a request has no stored session:
 *
 * - `no-cookie`: the request sent no cookie with the session's name.
 * - `duplicate-cookie`: it sent more than one, so which is the
 *   application's own cannot be known.
 * - `unreadable-cookie`: the cookie's value did not decrypt.
 * - `malformed-id`: it decrypted to something not shaped like an ID.
 * - `unknown-id`: no stored session has that ID.
 * - `unreadable-row`: the stored row is outside its domain.
 * - `expired`: the session is past its absolute deadline.
 * - `idle`: the session was unused for longer than the idle timeout.
 */
export type SessionAbsenceReason =
    | "no-cookie"
    | "duplicate-cookie"
    | "unreadable-cookie"
    | "malformed-id"
    | "unknown-id"
    | "unreadable-row"
    | "expired"
    | "idle";
