import { FirstPasswordMail } from "#voltis/modules/Auth/Mail/FirstPasswordMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * The fixture app's own mail class for this auth email. Its text body
 * holds each value the framework handed it on a line of its own, so
 * `AuthMailReading` reads the link, the code or the address back out of
 * the mail that was sent.
 */
export class AccountsFirstPasswordMail extends FirstPasswordMail
{
    public static override readonly displayName: string = "AccountsFirstPasswordMail";

    public override subject(): string
    {
        return "Choose your password";
    }

    public override text(): string
    {
        return text`
            KIND:first-password
            LINK:${ this.props.setPasswordUrl }
            EXPIRES-AT-MS:${ this.props.expiresAt.toEpochMilliseconds() }
        `;
    }
}
