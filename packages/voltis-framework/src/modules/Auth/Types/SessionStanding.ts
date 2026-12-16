import type { ActiveImpersonation } from "#voltis/modules/Auth/Types/ActiveImpersonation";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * How a signed-in request's session stands as the request ends: whose
 * it is, the sessions-invalidated stamp it is established under, and
 * the impersonation it records. An open stream of the request is held
 * to this for as long as it stays open.
 */
export type SessionStanding = {
    /** The session's own user. */
    readonly sessionUserId: SessionUserId;

    readonly establishedStamp: string;

    /** The impersonation in force, or `null` when the session's user acts as themself. */
    readonly impersonation: ActiveImpersonation | null;
};
