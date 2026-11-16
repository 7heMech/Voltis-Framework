import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionRevocationScope } from "@voltis/modules/Session/Types/SessionRevocationScope";

/**
 * Sessions were revoked: deleted from the store by something other than
 * their own request, so each stops working on its next request.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the deletion has run, including when it found no
 * session to delete. A session id that is not a uuid names no session,
 * so revoking one runs nothing and dispatches nothing.
 */
export class SessionsRevokedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "SessionsRevokedEvent";

    public constructor(
        /** Which sessions the revocation covered. */
        public readonly scope: SessionRevocationScope,
        /** How many sessions it deleted. */
        public readonly revokedCount: number
    )
    {
        super();
    }
}
