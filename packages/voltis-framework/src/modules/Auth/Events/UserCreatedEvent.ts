import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A user was created by `Auth.createUser()`.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the user's row stands, so after the COMMIT when the
 * call ran inside a transaction, and never for an insert that was
 * rolled back. It carries the user's id and plain values, never the
 * row.
 */
export class UserCreatedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "UserCreatedEvent";

    public constructor(
        public readonly userId: SessionUserId,
        /**
         * Whether the user was created with a password. One without is an
         * account someone else made for a person.
         */
        public readonly hasPassword: boolean,
        /** Whether the user's address was marked verified as the user was created. */
        public readonly isEmailVerified: boolean
    )
    {
        super();
    }
}
