// Composed over `queue-live-app` as `modules/AuthProbe/Application/Mail/ProbeEmailChangeCodeMail.ts`.
import { EmailChangeCodeMail } from "@voltis/modules/Auth/Mail/EmailChangeCodeMail";
import { text } from "@voltis/modules/Mail/Helpers/text";

/**
 * The live fixture app's own mail class for the code sent to a new address during a change of address, as an
 * application names one in `Auth.configure()`. It is needed because auth
 * sends each email only through the mail class the app names for it. Its
 * text body holds each value auth hands it on a line of its own (`KIND:`,
 * `LINK:`, `CODE:`), so `AuthMailReading` reads the link or the code back
 * out of the mail the local mail server received.
 */
export class ProbeEmailChangeCodeMail extends EmailChangeCodeMail
{
    public static override readonly displayName: string = "ProbeEmailChangeCodeMail";

    public override subject(): string
    {
        return "email-change-code";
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
