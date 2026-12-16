import { AuthMailProtocol } from "#voltis/modules/Auth/Mail/AuthMailProtocol";
import type { FirstPasswordMailProps } from "#voltis/modules/Auth/Types/FirstPasswordMailProps";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";

/**
 * The base an app's own mail class extends for the email that lets a
 * person set the first password of an account made for them with none.
 * The app writes the subject and the bodies. The framework sends the
 * class, to the user's address, and hands it its props:
 * `setPasswordUrl`, the full address of the app's set-password page
 * with the link's token in it, and `expiresAt`, when the link stops
 * working.
 *
 * The app names its class once, in `Auth.configure()`, as
 * `mail.firstPassword`. The class only shows what it is handed: it
 * makes no link or token itself, so a preview of it makes none.
 */
export abstract class FirstPasswordMail extends MailMessage<FirstPasswordMailProps>
{
    public static override readonly displayName: string = "FirstPasswordMail";

    /** Marks a class as one that extends this base, for `Auth.configure()`. */
    public static readonly [AuthMailProtocol.FIRST_PASSWORD_BRAND]: true = true;
}
