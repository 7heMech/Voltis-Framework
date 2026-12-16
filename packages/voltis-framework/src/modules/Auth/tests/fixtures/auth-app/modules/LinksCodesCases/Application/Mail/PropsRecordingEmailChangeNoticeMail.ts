import { EmailChangeNoticeMail } from "#voltis/modules/Auth/Mail/EmailChangeNoticeMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * A mail class for this auth email that writes, beside each value the
 * framework handed it, the names of every prop it was handed, sorted,
 * on a `PROPS:` line of its text body. The mail suites read that line
 * to pin the props each kind of auth email is given, and that nothing
 * else, such as a bare token or an undisplayed code, is handed over.
 */
export class PropsRecordingEmailChangeNoticeMail extends EmailChangeNoticeMail
{
    public static override readonly displayName: string = "PropsRecordingEmailChangeNoticeMail";

    public override subject(): string
    {
        return "Your email address was changed";
    }

    public override text(): string
    {
        return text`
            KIND:email-change-notice
            PROPS:${ this.recordedPropNames() }
            NEW-EMAIL:${ this.props.newEmail }
            CHANGED-AT-MS:${ this.props.changedAt.toEpochMilliseconds() }
        `;
    }

    private recordedPropNames(): string
    {
        return Object.keys(this.props).sort().join(",");
    }
}
