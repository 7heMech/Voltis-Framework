import type { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A sign-in with an address and a password failed. It is where an app
 * adds a check of its own after repeated failures, such as a challenge
 * before the next try.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched inside the sign-in, before the failure is answered.
 *
 * The address is personal data, and the framework never logs it: a
 * listener that records it is responsible for it.
 */
export class SignInFailedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "SignInFailedEvent";

    public constructor(
        /** The address tried, trimmed, or `null` when what was sent is not an email address. */
        public readonly emailAddress: string | null,
        /** The id of the user who has that address, or `null` when nobody has. */
        public readonly userId: SessionUserId | null,
        public readonly reason: SignInFailureReason
    )
    {
        super();
    }
}
