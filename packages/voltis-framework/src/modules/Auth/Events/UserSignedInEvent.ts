import type { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A user was signed in: a request's session, saved, now belongs to a
 * user it did not belong to when the request began.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the session's save stands, before the response is
 * sent, so never for a sign-in whose session was not saved. It carries
 * ids and plain values, never the user's row.
 */
export class UserSignedInEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "UserSignedInEvent";

    public constructor(
        public readonly userId: SessionUserId,
        /** How the user signed in: `password`, `magic-link` or `direct`. */
        public readonly method: SignInMethod,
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
