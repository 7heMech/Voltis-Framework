import { EmailChangeCodeMail } from "#voltis/modules/Auth/Mail/EmailChangeCodeMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * The fixture app's own mail class for this auth email. Its text body
 * holds each value the framework handed it on a line of its own, so
 * `AuthMailReading` reads the link, the code or the address back out of
 * the mail that was sent.
 */
export class AccountsEmailChangeCodeMail extends EmailChangeCodeMail
{
    public static override readonly displayName: string = "AccountsEmailChangeCodeMail";

    public override subject(): string
    {
        return "Confirm your new email address";
    }

    public override text(): string
    {
        return text`
            KIND:email-change-code
            CODE:${ this.props.code }
            EXPIRES-AT-MS:${ this.props.expiresAt.toEpochMilliseconds() }
        `;
    }
}
