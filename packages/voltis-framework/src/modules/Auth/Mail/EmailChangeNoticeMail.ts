import { AuthMailProtocol } from "#voltis/modules/Auth/Mail/AuthMailProtocol";
import type { EmailChangeNoticeMailProps } from "#voltis/modules/Auth/Types/EmailChangeNoticeMailProps";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/**
 * The base an app's own mail class extends for the notice that an
 * account's email address was changed. The app writes the subject and
 * the bodies. The framework sends the class, to the address the
 * account had before, and hands it its props: `newEmail`, the address
 * the change gave the account, and `changedAt`, when it was changed.
 *
 * It is how an owner learns of a change they did not make, so it
 * should say what to do in that case. It is sent only when the address
 * the account had was a verified one.
 *
 * The app names its class once, in `Auth.configure()`, as
 * `mail.emailChangeNotice`.
 */
export abstract class EmailChangeNoticeMail extends MailMessage<EmailChangeNoticeMailProps>
{
    public static override readonly displayName: string = "EmailChangeNoticeMail";

    /** Marks a class as one that extends this base, for `Auth.configure()`. */
    public static readonly [AuthMailProtocol.EMAIL_CHANGE_NOTICE_BRAND]: true = true;
}
