import type { ImpersonationEndReason } from "#voltis/modules/Auth/Enums/ImpersonationEndReason";
import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * Signing in as another user ended: the impersonator's session, saved,
 * no longer records it, or the session itself ended.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the session's save stands, before the response is
 * sent. The session's own user does not change when an impersonation
 * stops, so no `UserSignedOutEvent` is dispatched with it. It carries
 * ids and plain values, never a user's row.
 */
export class ImpersonationEndedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "ImpersonationEndedEvent";

    public constructor(
        /** The user who was doing it. */
        public readonly impersonatorId: SessionUserId,
        /** The user they were signed in as. */
        public readonly userId: SessionUserId,
        /** Why it ended. */
        public readonly reason: ImpersonationEndReason,
        /**
         * The id of the session row it was recorded on, never the ID in
         * the visitor's cookie.
         */
        public readonly sessionId: string | null
    )
    {
        super();
    }
}
