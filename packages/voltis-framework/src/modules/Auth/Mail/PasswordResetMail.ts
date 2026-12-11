import { AuthMailProtocol } from "#voltis/modules/Auth/Mail/AuthMailProtocol";
import type { PasswordResetMailProps } from "#voltis/modules/Auth/Types/PasswordResetMailProps";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/**
 * The base an app's own mail class extends for a password reset
 * email. The app writes the subject and the bodies. The framework sends
 * the class, to the user's address, and hands it its props: `resetUrl`,
 * the full address of the app's reset page with the link's token in
 * it, and `expiresAt`, when the link stops working.
 *
 * The app names its class once, in `Auth.configure()`, as
 * `mail.passwordReset`. The class only shows what it is handed: it
 * makes no link or token itself, so a preview of it makes none.
 */
export abstract class PasswordResetMail extends MailMessage<PasswordResetMailProps>
{
    public static override readonly displayName: string = "PasswordResetMail";

    /** Marks a class as one that extends this base, for `Auth.configure()`. */
    public static readonly [AuthMailProtocol.PASSWORD_RESET_BRAND]: true = true;
}
