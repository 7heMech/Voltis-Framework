import { PasswordResetMail } from "@voltis/modules/Auth/Mail/PasswordResetMail";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * The fixture app's own mail class for this auth email. Its text body
 * holds each value the framework handed it on a line of its own, so
 * `AuthMailReading` reads the link, the code or the address back out of
 * the mail that was sent.
 */
export class AccountsPasswordResetMail extends PasswordResetMail
{
    public static override readonly displayName: string = "AccountsPasswordResetMail";

    public override subject(): string
    {
        return "Reset your password";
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
