import type { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A sign-in failed: one with an address and a password, or one with a
 * magic link. It is where an app adds a check of its own after repeated
 * failures, such as a challenge before the next try.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched inside the sign-in, before the failure is answered.
 *
 * The address is personal data, and the framework never logs it: a
 * listener that records it is responsible for it. A failed magic link
 * carries no address.
 */
export class SignInFailedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "SignInFailedEvent";

    public constructor(
        /**
         * The address tried, trimmed, or `null` when what was sent is not
         * an email address, and for a magic link, which is not tried
         * with one.
         */
        public readonly emailAddress: string | null,
        /**
         * The id of the user the sign-in was for: the one who has the
         * address, or the one the magic link was made for. `null` when
         * there is none.
         */
        public readonly userId: SessionUserId | null,
        public readonly reason: SignInFailureReason
    )
    {
        super();
    }
}
