// Composed over `queue-live-app` as `modules/AuthProbe/Application/Mail/ProbePasswordResetMail.ts`.
import { PasswordResetMail } from "@voltis/modules/Auth/Mail/PasswordResetMail";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * The live fixture app's own mail class for the password reset email, as an
 * application names one in `Auth.configure()`. It is needed because auth
 * sends each email only through the mail class the app names for it. Its
 * text body holds each value auth hands it on a line of its own (`KIND:`,
 * `LINK:`, `CODE:`), so `AuthMailReading` reads the link or the code back
 * out of the mail the local mail server received.
 */
export class ProbePasswordResetMail extends PasswordResetMail
{
    public static override readonly displayName: string = "ProbePasswordResetMail";

    public override subject(): string
    {
        return "password-reset";
    }

    public override text(): string
    {
        return text`
            KIND:password-reset
            LINK:${ this.props.resetUrl }
            EXPIRES-AT-MS:${ this.props.expiresAt.toEpochMilliseconds() }
        `;
    }
}
