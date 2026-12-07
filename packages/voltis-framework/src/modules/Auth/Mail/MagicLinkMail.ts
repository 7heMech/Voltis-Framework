import { AuthMailProtocol } from "@voltis/modules/Auth/Mail/AuthMailProtocol";
import type { MagicLinkMailProps } from "@voltis/modules/Auth/Types/MagicLinkMailProps";
import { MailMessage } from "@voltis/modules/Mail/MailMessage";

/**
 * The base an app's own mail class extends for a magic sign-in email.
 * The app writes the subject and the bodies. The framework sends the
 * class, to the user's address, and hands it its props: `signInUrl`,
 * the full address of the app's magic link page with the link's token
 * in it, and `expiresAt`, when the link stops working.
 *
 * The app names its class once, in `Auth.configure()`, as
 * `mail.magicLink`. The class only shows what it is handed: it makes
 * no link or token itself, so a preview of it makes none.
 */
export abstract class MagicLinkMail extends MailMessage<MagicLinkMailProps>
{
    public static override readonly displayName: string = "MagicLinkMail";

    /** Marks a class as one that extends this base, for `Auth.configure()`. */
    public static readonly [AuthMailProtocol.MAGIC_LINK_BRAND]: true = true;
}
