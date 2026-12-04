import { EmailChangeNoticeMail } from "@voltis/modules/Auth/Mail/EmailChangeNoticeMail";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * The fixture app's own mail class for this auth email. Its text body
 * holds each value the framework handed it on a line of its own, so
 * `AuthMailReading` reads the link, the code or the address back out of
 * the mail that was sent.
 */
export class AccountsEmailChangeNoticeMail extends EmailChangeNoticeMail
{
    public static override readonly displayName: string = "AccountsEmailChangeNoticeMail";

    public override subject(): string
    {
        return "Your email address was changed";
    }

    public override text(): string
    {
        return text`
            KIND:email-change-notice
            NEW-EMAIL:${ this.props.newEmail }
            CHANGED-AT-MS:${ this.props.changedAt.toEpochMilliseconds() }
        `;
    }
}
