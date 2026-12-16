import type { PasswordChangeReason } from "#voltis/modules/Auth/Enums/PasswordChangeReason";
import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * A user's password was changed.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the new password stands, after the sessions the
 * change ends were revoked, and whether or not revoking them succeeded.
 * It carries the user's id and plain values, never the password or its
 * hash.
 */
export class PasswordChangedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "PasswordChangedEvent";

    public constructor(
        public readonly userId: SessionUserId,
        /** How it was changed: `reset`, `change` or `set`. */
        public readonly reason: PasswordChangeReason,
        /**
         * Whether the change ended the user's sessions: every one of
         * them for a reset or a set, and every one but the session that
         * made it for a change.
         */
        public readonly endedSessions: boolean
    )
    {
        super();
    }
}
