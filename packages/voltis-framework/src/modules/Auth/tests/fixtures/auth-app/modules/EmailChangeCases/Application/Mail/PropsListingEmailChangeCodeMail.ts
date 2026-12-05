import { EmailChangeCodeMail } from "@voltis/modules/Auth/Mail/EmailChangeCodeMail";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * A mail class for the code of a change of address that writes, beside
 * what the fixture's own class writes, the names of every prop the
 * framework handed it, sorted, on a `PROPS` line. The change of address
 * suite reads that line to show the email is handed the code and its
 * expiry and nothing else: not the address the account has, and not the
 * user.
 */
export class PropsListingEmailChangeCodeMail extends EmailChangeCodeMail
{
    public static override readonly displayName: string = "PropsListingEmailChangeCodeMail";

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
            PROPS:${ Object.keys(this.props).sort().join(",") }
        `;
    }
}
