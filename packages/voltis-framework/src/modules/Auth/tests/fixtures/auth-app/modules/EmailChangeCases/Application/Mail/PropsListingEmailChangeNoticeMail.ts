import { EmailChangeNoticeMail } from "@voltis/modules/Auth/Mail/EmailChangeNoticeMail";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * A mail class for the notice of a changed address that writes, beside
 * what the fixture's own class writes, the names of every prop the
 * framework handed it, sorted, on a `PROPS` line, so the change of
 * address suites can show the notice is handed the new address and the
 * time of the change and nothing else.
 */
export class PropsListingEmailChangeNoticeMail extends EmailChangeNoticeMail
{
    public static override readonly displayName: string = "PropsListingEmailChangeNoticeMail";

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
            PROPS:${ Object.keys(this.props).sort().join(",") }
        `;
    }
}
