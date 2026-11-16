import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * What a request asked a session's user to become: no change, or a user
 * to set, where `null` leaves the session with none.
 */
export type SessionUserChange =
    | { readonly change: "unchanged" }
    | { readonly change: "set"; readonly userId: SessionUserId | null };
