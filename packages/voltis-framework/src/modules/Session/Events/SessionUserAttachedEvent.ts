import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * A user was attached to a session by `session.attachUser()`, as
 * signing in does. The session's ID was rotated with it.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the change it reports is stored, and before the
 * response is sent. It carries the session row's id, never the ID in the
 * visitor's cookie.
 */
export class SessionUserAttachedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "SessionUserAttachedEvent";

    public constructor(
        /** The session row's id, which stays the same when the session's ID rotates. */
        public readonly sessionId: string,
        /** The user now attached. */
        public readonly userId: SessionUserId,
        /** The user the session had before, or `null` when it had none. */
        public readonly previousUserId: SessionUserId | null,
        /** The address the request came from, or `null` when it carried none. */
        public readonly ipAddress: string | null,
        /** The request's user agent, or `null` when it sent none that could be stored. */
        public readonly userAgent: string | null
    )
    {
        super();
    }
}
