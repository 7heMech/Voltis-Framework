import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A user was signed out of one session: a request's session, saved, no
 * longer belongs to the user it belonged to when the request began. The
 * user signed out, signed in as someone else, or the session was ended
 * because its user is gone or was signed out everywhere.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the session's save stands, before the response is
 * sent. A user signed out everywhere by a revocation is reported by the
 * session's own `SessionsRevokedEvent`.
 */
export class UserSignedOutEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "UserSignedOutEvent";

    public constructor(
        public readonly userId: SessionUserId,
        /**
         * The id of the session row the user was signed out of, never the
         * ID in the visitor's cookie.
         */
        public readonly sessionId: string | null
    )
    {
        super();
    }
}
