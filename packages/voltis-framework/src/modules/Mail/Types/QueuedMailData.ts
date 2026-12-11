import type { MailAddress } from "#voltis/modules/Mail/Types/MailAddress";

/** The mail a queued delivery builds: a mail class by its key, with its props, or an inline mail's own text. */
export type QueuedMailContent =
    | {
        readonly kind: "class";

        /** The key the container finds the mail class again by. */
        readonly classKey: string;

        /** The mail class's name as its source declares it, for a report made without loading the class. */
        readonly className: string;

        readonly props: object;
    }
    | {
        readonly kind: "inline";
        readonly subject: string;
        readonly text: string;
        readonly headers: Readonly<Record<string, string>>;
    };

/**
 * A queued mail as the queue stores it, and as a queue worker reads it
 * back: what to build, who it goes to, and the id it was given when it
 * was queued. Plain data throughout, since the queue stores it as JSON.
 *
 * It holds no rendered email. A worker builds the mail when it sends it,
 * so no signed link is kept in the queue's tables.
 */
export type QueuedMailData = {
    /** The form this data is written in, so a later form can be told apart. */
    readonly version: 1;

    readonly messageId: string;

    /** The mailer to send through, by its name in `config/mail.ts`. */
    readonly mailer: string;

    readonly mail: QueuedMailContent;
    readonly to: readonly MailAddress[];
    readonly cc: readonly MailAddress[];
    readonly bcc: readonly MailAddress[];

    /** Who a reply goes to, as the call named them. Empty leaves it to the mail. */
    readonly replyTo: readonly MailAddress[];

    /** The sender the call named, or `null` to leave it to the mail and `config/mail.ts`. */
    readonly from: MailAddress | null;
};
