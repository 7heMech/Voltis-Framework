import { EmailVerificationMail } from "#voltis/modules/Auth/Mail/EmailVerificationMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * A mail class for this auth email that writes, beside each value the
 * framework handed it, the names of every prop it was handed, sorted,
 * on a `PROPS:` line of its text body. The mail suites read that line
 * to pin the props each kind of auth email is given, and that nothing
 * else, such as a bare token or an undisplayed code, is handed over.
 */
export class PropsRecordingEmailVerificationMail extends EmailVerificationMail
{
    public static override readonly displayName: string = "PropsRecordingEmailVerificationMail";

    public override subject(): string
    {
        return "Verify your email address";
    }

    public override text(): string
    {
        return text`
            KIND:email-verification
            PROPS:${ this.recordedPropNames() }
            CODE:${ this.props.code }
            LINK:${ this.props.verifyUrl }
            EXPIRES-AT-MS:${ this.props.expiresAt.toEpochMilliseconds() }
        `;
    }

    private recordedPropNames(): string
    {
        return Object.keys(this.props).sort().join(",");
    }
}
