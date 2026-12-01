import type { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * What follows a change to a user that stands, for
 * `UserSessionRevoker.revokeThenDispatch()`: the sessions the change
 * ends, and the events that report it.
 */
export type SessionRevocationWithEvents = {
    /** The user the change is about, named in the error logged when the revocation fails. */
    readonly userId: SessionUserId;

    /**
     * The sessions the change ends:
     *
     * - `none`: the change ends no session, so only the events go out.
     * - `revoke`: `revokeSessions` deletes them, and `failureMessage`
     *   is the error logged when that fails, saying what becomes of
     *   the sessions it missed.
     */
    readonly revocation:
        | { readonly kind: "none" }
        | {
            readonly kind: "revoke";
            readonly revokeSessions: () => Promise<unknown>;
            readonly failureMessage: string;
        };

    /** Dispatched in this order once the revocation has run, whether or not it succeeded. */
    readonly events: readonly FrameworkEvent[];
};
