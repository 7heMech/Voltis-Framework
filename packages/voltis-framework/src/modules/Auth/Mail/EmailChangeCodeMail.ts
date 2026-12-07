import { AuthMailProtocol } from "@voltis/modules/Auth/Mail/AuthMailProtocol";
import type { EmailChangeCodeMailProps } from "@voltis/modules/Auth/Types/EmailChangeCodeMailProps";
import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/**
 * The base an app's own mail class extends for the email that carries
 * the code a signed-in user types in to prove the address they asked
 * to change to. The app writes the subject and the bodies. The
 * framework sends the class, to the new address, and hands it its
 * props: `code`, shown as two groups of four, and `expiresAt`, when
 * the code stops working.
 *
 * The email goes to an address the account does not have yet, which
 * may not be the user's own if they mistyped it. So it should say what
 * the code is for and name nothing about the account.
 *
 * The app names its class once, in `Auth.configure()`, as
 * `mail.emailChangeCode`. The class only shows what it is handed: it
 * makes no code itself, so a preview of it makes none.
 */
export abstract class EmailChangeCodeMail extends MailMessage<EmailChangeCodeMailProps>
{
    public static override readonly displayName: string = "EmailChangeCodeMail";

    /** Marks a class as one that extends this base, for `Auth.configure()`. */
    public static readonly [AuthMailProtocol.EMAIL_CHANGE_CODE_BRAND]: true = true;
}
