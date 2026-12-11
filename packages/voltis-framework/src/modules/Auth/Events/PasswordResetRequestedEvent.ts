import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * A password reset link was made for a user and its mail was sent,
 * after `Passwords.sendResetLink()` was called with their address.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched where the link is made, by whatever sends the mail: a
 * queue worker, when auth mail is queued on a connection a worker
 * serves, and the call itself otherwise. It is never dispatched for an
 * address with no account, nor for a request made within
 * `auth.passwords.resendAfter` of the last, which makes no link. It
 * carries the user's id, never the link or its token.
 */
export class PasswordResetRequestedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "PasswordResetRequestedEvent";

    public constructor(public readonly userId: SessionUserId)
    {
        super();
    }
}
