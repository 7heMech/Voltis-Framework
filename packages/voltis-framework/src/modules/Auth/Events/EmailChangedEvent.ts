import type { EmailChangeReason } from "@voltis/modules/Auth/Enums/EmailChangeReason";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A user's email address was changed: by the signed-in user, who asked
 * for the change and proved the new address, or by the app's own code,
 * with `Auth.changeEmail()`.
 *
 * A framework event: listen to it in a module's `events()` hook. It is
 * dispatched once the new address stands, after the sessions the
 * change ends were revoked, and whether or not revoking them
 * succeeded. A change that was only asked for dispatches
 * `EmailChangeRequestedEvent` instead, since the address has not
 * changed by then.
 *
 * It carries both addresses, for a listener that keeps its own record
 * or tells another system. The framework itself logs neither. It also
 * says whether a notice of the change goes to the address the account
 * had, so a listener that tells the user of the change can follow the
 * same choice, such as an admin's change made with no notice.
 */
export class EmailChangedEvent extends FrameworkEvent
{
    public static override readonly displayName: string = "EmailChangedEvent";

    public constructor(
        public readonly userId: SessionUserId,
        /** The address the account had before this change. */
        public readonly previousEmail: string,
        /** The address this change gave the account. */
        public readonly newEmail: string,
        /** How it was changed: `confirmed` by the user, or `set` by the app's own code. */
        public readonly reason: EmailChangeReason,
        /**
         * Whether a notice of this change goes to the address the
         * account had: `true` when that address had been verified,
         * unless `Auth.changeEmail()` was called with
         * `notifyPreviousAddress: false`. The notice is handed to the
         * mailer or the queue after this event is dispatched, so `true`
         * says the framework sends one, not that it arrived: a notice
         * that cannot be sent is logged.
         */
        public readonly notifiesPreviousAddress: boolean
    )
    {
        super();
    }
}
