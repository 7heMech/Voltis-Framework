import type { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * What a queued auth email's job carries: which email, and for whom. It
 * never carries a token, a code or a link: the worker that sends the
 * email makes those, so none is ever stored in the queue's tables.
 *
 * The notice of a changed address also carries the two addresses and
 * the time of the change, since it is sent to the address the user's
 * row no longer holds. Every other email is sent to an address read
 * from the database as it is sent.
 */
export type SendAuthMailRequest =
    | {
        readonly kind: Exclude<AuthMailKind, typeof AuthMailKind.EmailChangeNotice>;
        readonly userId: SessionUserId;
    }
    | {
        readonly kind: typeof AuthMailKind.EmailChangeNotice;
        readonly userId: SessionUserId;

        /** The address the account had before the change, which the notice is sent to. */
        readonly previousEmail: string;

        /** The address the account was given. */
        readonly newEmail: string;

        /** When the address was changed, in milliseconds since the Unix epoch. */
        readonly changedAtMs: number;
    };
