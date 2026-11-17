import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * Which sessions a revocation covered:
 *
 * - `one-session`: the session named, whoever it belonged to.
 * - `user`: a user's sessions, sparing `sparedSessionId` when one was
 *   named, as "sign out my other devices" spares the one asking.
 * - `everyone`: every session in the store.
 */
export type SessionRevocationScope =
    | { readonly kind: "one-session"; readonly sessionId: string }
    | { readonly kind: "user"; readonly userId: SessionUserId; readonly sparedSessionId: string | null }
    | { readonly kind: "everyone" };
