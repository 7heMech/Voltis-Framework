// Composed over `queue-live-app` as `modules/AuthProbe/Application/Mail/ProbeFirstPasswordMail.ts`.
import { FirstPasswordMail } from "#voltis/modules/Auth/Mail/FirstPasswordMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * The live fixture app's own mail class for the email that lets a new user choose a first password, as an
 * application names one in `Auth.configure()`. It is needed because auth
 * sends each email only through the mail class the app names for it. Its
 * text body holds each value auth hands it on a line of its own (`KIND:`,
 * `LINK:`, `CODE:`), so `AuthMailReading` reads the link or the code back
 * out of the mail the local mail server received.
 */
export class ProbeFirstPasswordMail extends FirstPasswordMail
{
    public static override readonly displayName: string = "ProbeFirstPasswordMail";

    public override subject(): string
    {
        return "first-password";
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
