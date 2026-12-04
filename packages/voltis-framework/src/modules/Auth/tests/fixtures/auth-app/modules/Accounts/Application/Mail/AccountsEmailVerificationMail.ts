import { EmailVerificationMail } from "@voltis/modules/Auth/Mail/EmailVerificationMail";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * The fixture app's own mail class for this auth email. Its text body
 * holds each value the framework handed it on a line of its own, so
 * `AuthMailReading` reads the link, the code or the address back out of
 * the mail that was sent.
 */
export class AccountsEmailVerificationMail extends EmailVerificationMail
{
    public static override readonly displayName: string = "AccountsEmailVerificationMail";

    public override subject(): string
    {
        return "Verify your email address";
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
