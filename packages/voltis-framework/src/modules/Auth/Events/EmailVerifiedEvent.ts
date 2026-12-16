import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * A user's email address was marked verified: by the code they typed
 * in, with `EmailVerification.verify()`, or by a password reset on an
 * account whose address had never been verified, which proves the
 * mailbox as a code does.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the change stands, and only when it changed the
 * user's row, so never for an address that was already verified. It
 * carries the user's id, never the address.
 */
export class EmailVerifiedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "EmailVerifiedEvent";

    public constructor(public readonly userId: SessionUserId)
    {
        super();
    }
}
