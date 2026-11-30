import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A user was deleted by `Auth.deleteUser()`, or retired, when the
 * users table has soft deletes.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the delete stands, so after the COMMIT when the call
 * ran inside a transaction, and after the user's sessions were revoked.
 * It carries the user's id, never the row, which is gone.
 */
export class UserDeletedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "UserDeletedEvent";

    public constructor(
        public readonly userId: SessionUserId,
        /**
         * Whether the row was retired and kept, as a table with soft
         * deletes does, rather than deleted.
         */
        public readonly wasRetired: boolean
    )
    {
        super();
    }
}
