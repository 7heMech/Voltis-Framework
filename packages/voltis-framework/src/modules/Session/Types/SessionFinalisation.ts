import type { Cookie } from "@voltis/modules/Http/Cookies/Cookie";

/**
 * Where one request's session is in being finalised:
 *
 * - `pending`: the response has not been finalised yet.
 * - `finalised`: the one save was made, or nothing needed saving.
 *   `cookie` is what the response must carry for it.
 * - `save-failed`: the save threw. It is not tried again, and no cookie
 *   is sent.
 */
export type SessionFinalisation =
    | { readonly stage: "pending" }
    | { readonly stage: "finalised"; readonly cookie: SessionCookieChange }
    | { readonly stage: "save-failed" };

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
