// Composed over `queue-live-app` as `modules/AuthProbe/Application/Mail/ProbeEmailChangeNoticeMail.ts`.
import { EmailChangeNoticeMail } from "#voltis/modules/Auth/Mail/EmailChangeNoticeMail";
import { text } from "#voltis/modules/Mail/Helpers/text";

/**
 * The live fixture app's own mail class for the notice sent to the old address after a change of address, as an
 * application names one in `Auth.configure()`. It is needed because auth
 * sends each email only through the mail class the app names for it. Its
 * text body holds each value auth hands it on a line of its own (`KIND:`,
 * `LINK:`, `CODE:`), so `AuthMailReading` reads the link or the code back
 * out of the mail the local mail server received.
 */
export class ProbeEmailChangeNoticeMail extends EmailChangeNoticeMail
{
    public static override readonly displayName: string = "ProbeEmailChangeNoticeMail";

    public override subject(): string
    {
        return "email-change-notice";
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
