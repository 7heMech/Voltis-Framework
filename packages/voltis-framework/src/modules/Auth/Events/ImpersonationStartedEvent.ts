import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * A user was signed in as another user: the impersonator's session,
 * saved, now records that its requests act as the other user.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the session's save stands, before the response is
 * sent. The session's own user does not change, so no
 * `UserSignedInEvent` is dispatched with it. It carries ids and plain
 * values, never a user's row.
 */
export class ImpersonationStartedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "ImpersonationStartedEvent";

    public constructor(
        /** The user who is doing it. */
        public readonly impersonatorId: SessionUserId,
        /** The user they are signed in as. */
        public readonly userId: SessionUserId,
        /** The reason given to `impersonate()`, or `null` when none was. */
        public readonly reason: string | null,
        /** Whether requests that would change something are refused while it lasts. */
        public readonly isReadOnly: boolean,
        /** How long it may last before it ends by itself, in milliseconds. */
        public readonly maxDurationMs: number,
        /**
         * The session row's id, never the ID in the visitor's cookie.
         * `null` when the store reported none.
         */
        public readonly sessionId: string | null
    )
    {
        super();
    }
}
