import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionRevocationScope } from "@voltis/modules/Session/Types/SessionRevocationScope";

/**
 * Sessions were revoked: deleted from the store by something other than
 * their own request, so each stops working on its next request.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the deletion has run, and only when it deleted at
 * least one session: a revocation that found none, such as one naming
 * another user's session or a session id that is not a uuid, dispatches
 * nothing, so `revokedCount` is always at least one.
 */
export class SessionsRevokedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "SessionsRevokedEvent";

    public constructor(
        /** Which sessions the revocation covered. */
        public readonly scope: SessionRevocationScope,
        /** How many sessions it deleted: at least one. */
        public readonly revokedCount: number
    )
    {
        super();
    }
}
