import type { Cookie } from "#voltis/modules/Http/Cookies/Cookie";

/**
 * Where one request's session is in being finalised:
 *
 * - `pending`: the response has not been finalised yet.
 * - `finalised`: the one save was made, or nothing needed saving.
 *   `cookie` is what the response must carry for it, and `storedState`
 *   says whether the store now holds what the request's session holds.
 * - `save-failed`: the save threw. It is not tried again, and no cookie
 *   is sent.
 */
export type SessionFinalisation =
    | { readonly stage: "pending" }
    | { readonly stage: "finalised"; readonly cookie: SessionCookieChange; readonly storedState: SessionStoredState }
    | { readonly stage: "save-failed" };

/**
 * How the stored session stands beside what the request's session holds
 * in memory, once the request's save is over:
 *
 * - `in-step`: the store holds what the request's session holds, or
 *   neither holds anything.
 * - `superseded`: the write found the session's ID rotated, or the
 *   session revoked, while the request ran, so it wrote nothing.
 * - `not-saved`: the request was aborted, so no save was made.
 */
export type SessionStoredState = "in-step" | "superseded" | "not-saved";

/**
 * What a finalised session needs the response to carry:
 *
 * - `unchanged`: the browser's cookie, or its lack of one, is still right.
 * - `issued`: a new ID was stored, and `cookie` carries it.
 * - `expired`: the session was deleted and none replaced it, and `cookie`
 *   tells the browser to drop the one it holds.
 */
export type SessionCookieChange =
    | { readonly change: "unchanged" }
    | { readonly change: "issued"; readonly cookie: Cookie }
    | { readonly change: "expired"; readonly cookie: Cookie };
