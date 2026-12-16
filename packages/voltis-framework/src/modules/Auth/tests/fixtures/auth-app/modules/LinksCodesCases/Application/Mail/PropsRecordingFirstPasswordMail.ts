import { FirstPasswordMail } from "#voltis/modules/Auth/Mail/FirstPasswordMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * A mail class for this auth email that writes, beside each value the
 * framework handed it, the names of every prop it was handed, sorted,
 * on a `PROPS:` line of its text body. The mail suites read that line
 * to pin the props each kind of auth email is given, and that nothing
 * else, such as a bare token or an undisplayed code, is handed over.
 */
export class PropsRecordingFirstPasswordMail extends FirstPasswordMail
{
    public static override readonly displayName: string = "PropsRecordingFirstPasswordMail";

    public override subject(): string
    {
        return "Set your password";
    }

    public override text(): string
    {
        return text`
            KIND:first-password
            PROPS:${ this.recordedPropNames() }
            LINK:${ this.props.setPasswordUrl }
            EXPIRES-AT-MS:${ this.props.expiresAt.toEpochMilliseconds() }
        `;
    }

    private recordedPropNames(): string
    {
        return Object.keys(this.props).sort().join(",");
    }
}
