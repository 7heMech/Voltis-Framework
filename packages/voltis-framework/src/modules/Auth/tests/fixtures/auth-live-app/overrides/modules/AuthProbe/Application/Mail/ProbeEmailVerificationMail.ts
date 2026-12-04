// Composed over `queue-live-app` as `modules/AuthProbe/Application/Mail/ProbeEmailVerificationMail.ts`.
import { EmailVerificationMail } from "@voltis/modules/Auth/Mail/EmailVerificationMail";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * The live fixture app's own mail class for the email verification code's email, as an
 * application names one in `Auth.configure()`. It is needed because auth
 * sends each email only through the mail class the app names for it. Its
 * text body holds each value auth hands it on a line of its own (`KIND:`,
 * `LINK:`, `CODE:`), so `AuthMailReading` reads the link or the code back
 * out of the mail the local mail server received.
 */
export class ProbeEmailVerificationMail extends EmailVerificationMail
{
    public static override readonly displayName: string = "ProbeEmailVerificationMail";

    public override subject(): string
    {
        return "email-verification";
    }

    public override text(): string
    {
        return text`
            KIND:email-verification
            CODE:${ this.props.code }
            LINK:${ this.props.verifyUrl }
            EXPIRES-AT-MS:${ this.props.expiresAt.toEpochMilliseconds() }
        `;
    }
}
