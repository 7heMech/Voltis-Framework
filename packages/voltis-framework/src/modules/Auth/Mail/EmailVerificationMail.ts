import { AuthMailProtocol } from "@voltis/modules/Auth/Mail/AuthMailProtocol";
import type { EmailVerificationMailProps } from "@voltis/modules/Auth/Types/EmailVerificationMailProps";
import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/**
 * The base an app's own mail class extends for the email that carries
 * the code a signed-in user types in to prove their address. The app
 * writes the subject and the bodies. The framework sends the class, to
 * the user's address, and hands it its props: `code`, shown as two
 * groups of four, `expiresAt`, when the code stops working, and
 * `verifyUrl`, the address of the page the code is typed into.
 *
 * The link only opens that page. The code is what proves the address,
 * and it is checked against the signed-in user's own code alone, so
 * the email can be read on one device and the code typed on another.
 *
 * The app names its class once, in `Auth.configure()`, as
 * `mail.emailVerification`. The class only shows what it is handed: it
 * makes no code itself, so a preview of it makes none.
 */
export abstract class EmailVerificationMail extends MailMessage<EmailVerificationMailProps>
{
    public static override readonly displayName: string = "EmailVerificationMail";

    /** Marks a class as one that extends this base, for `Auth.configure()`. */
    public static readonly [AuthMailProtocol.EMAIL_VERIFICATION_BRAND]: true = true;
}
