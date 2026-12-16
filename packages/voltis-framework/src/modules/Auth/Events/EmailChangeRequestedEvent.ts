import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * A signed-in user asked to change their email address, with
 * `context.auth.requestEmailChange()`, and the change was saved to wait
 * for its code. Nothing about the account has changed yet: the address
 * changes only when the code sent to the new one is typed in, which
 * dispatches `EmailChangedEvent`.
 *
 * A framework event: listen to it in a module's `events()` hook, to
 * keep a record of the request or to tell the account's owner another
 * way. It is dispatched by the call, once the change is saved and its
 * code's email has been handed on to be sent, whether or not that
 * email could then be sent. A request answered `too-soon` saved
 * nothing and dispatches nothing, and so do a new code sent for a
 * waiting change and a cancelled change.
 *
 * It carries both addresses, for a listener that keeps its own record.
 * The framework itself logs neither.
 */
export class EmailChangeRequestedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "EmailChangeRequestedEvent";

    public constructor(
        public readonly userId: SessionUserId,
        /** The address the account has, which stays until the change is confirmed. */
        public readonly currentEmail: string,
        /** The address the user asked to change to. */
        public readonly requestedEmail: string
    )
    {
        super();
    }
}
