import { EmailChangeCodeMail } from "#voltis/modules/Auth/Mail/EmailChangeCodeMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * A mail class for this auth email that writes, beside each value the
 * framework handed it, the names of every prop it was handed, sorted,
 * on a `PROPS:` line of its text body. The mail suites read that line
 * to pin the props each kind of auth email is given, and that nothing
 * else, such as a bare token or an undisplayed code, is handed over.
 */
export class PropsRecordingEmailChangeCodeMail extends EmailChangeCodeMail
{
    public static override readonly displayName: string = "PropsRecordingEmailChangeCodeMail";

    public override subject(): string
    {
        return "Confirm your new email address";
    }

    public override text(): string
    {
        return text`
            KIND:email-change-code
            PROPS:${ this.recordedPropNames() }
            CODE:${ this.props.code }
            EXPIRES-AT-MS:${ this.props.expiresAt.toEpochMilliseconds() }
        `;
    }

    private recordedPropNames(): string
    {
        return Object.keys(this.props).sort().join(",");
    }
}
