import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";

/**
 * What became of a request for a session's lease:
 *
 * - `acquired`: the lease is the caller's, and `record` is the session as
 *   stored at that moment.
 * - `unavailable`: another request holds the lease, or the row no longer
 *   holds the ID the caller loaded it by.
 */
export type SessionLockOutcome =
    | { readonly outcome: "acquired"; readonly record: SessionRecord }
    | { readonly outcome: "unavailable" };

/** Whether a release found the lease still held by the owner it named. */
export type SessionLockRelease =
    | { readonly outcome: "released" }
    | { readonly outcome: "not-held" };
